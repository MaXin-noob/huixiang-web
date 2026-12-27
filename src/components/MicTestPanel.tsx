import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Slider, Switch } from '@douyinfe/semi-ui';
import { createAudioContext } from '../audio/context';
import type { MicProcessingOptions } from '../protocol';
import './settings-page.css';

/** 试听默认音量：留足余量，避免一开就把扬声器推到啸叫。 */
const DEFAULT_MONITOR_VOLUME = 0.25;

interface MicTestGraph {
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  monitor: GainNode;
  raf: number | null;
}

interface MicTestPanelProps {
  /** 正在语音通话开麦：复用 App 的实时电平，并禁止同时开启第二个麦克风测试。 */
  micOn: boolean;
  /** App 的通话麦克风电平（0–1），micOn 时用于电平条。 */
  micLevel: number;
  micProcessing: MicProcessingOptions;
  micDeviceId?: string;
}

function describeMicTestError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : e instanceof Error ? e.name : '';
  const msg = e instanceof Error ? e.message : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '没有麦克风权限，请在浏览器或系统设置中允许回响使用麦克风后重试';
  }
  if (name === 'NotFoundError') return '没有找到可用的麦克风';
  if (name === 'NotReadableError') return '麦克风正被其他程序占用，无法开始测试';
  if (name === 'AbortError') return '麦克风启动被中断，请重试';
  if (msg) return `麦克风测试失败：${msg}`;
  return '麦克风测试失败，请重试';
}

export default function MicTestPanel({
  micOn,
  micLevel,
  micProcessing,
  micDeviceId = '',
}: MicTestPanelProps) {
  const [testOn, setTestOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState(0);
  const [monitorOn, setMonitorOn] = useState(false);
  const [monitorVolume, setMonitorVolume] = useState(DEFAULT_MONITOR_VOLUME);
  const [error, setError] = useState('');
  const graphRef = useRef<MicTestGraph | null>(null);
  const micOnRef = useRef(micOn);
  const monitorOnRef = useRef(false);
  const monitorVolumeRef = useRef(DEFAULT_MONITOR_VOLUME);
  const runRef = useRef(0);
  micOnRef.current = micOn;

  const cleanupGraph = useCallback(() => {
    runRef.current += 1;
    const graph = graphRef.current;
    graphRef.current = null;
    monitorOnRef.current = false;
    if (!graph) return;
    if (graph.raf != null) cancelAnimationFrame(graph.raf);
    try {
      graph.source.disconnect();
      graph.analyser.disconnect();
      graph.monitor.disconnect();
    } catch {
      // 节点可能已经断开
    }
    graph.stream.getTracks().forEach((track) => track.stop());
    void graph.ctx.close();
  }, []);

  const stopTest = useCallback(() => {
    cleanupGraph();
    setTestOn(false);
    setBusy(false);
    setMonitorOn(false);
    setLevel(0);
  }, [cleanupGraph]);

  // 离开设置页 / 卸载时释放测试流、AudioContext、节点和动画帧。
  useEffect(() => cleanupGraph, [cleanupGraph]);

  // 正在通话开麦时不允许同时测试：立即停掉测试，只复用通话电平。
  useEffect(() => {
    if (!micOn) return;
    cleanupGraph();
    setTestOn(false);
    setBusy(false);
    setMonitorOn(false);
    setLevel(0);
  }, [micOn, cleanupGraph]);

  // 输入处理或设备改变时，正在进行的测试用旧约束继续跑会误导用户，直接停掉让用户重开。
  const processingKey = `${micProcessing.echoCancellation}|${micProcessing.noiseSuppression}|${micProcessing.autoGainControl}|${micDeviceId}`;
  const lastProcessingKeyRef = useRef(processingKey);
  useEffect(() => {
    if (lastProcessingKeyRef.current === processingKey) return;
    lastProcessingKeyRef.current = processingKey;
    if (!testOn) return;
    stopTest();
    setError('输入处理或麦克风设备已更改，测试已停止，请重新开始测试。');
  }, [processingKey, testOn, stopTest]);

  const applyMonitor = useCallback((on: boolean) => {
    const graph = graphRef.current;
    monitorOnRef.current = on;
    setMonitorOn(on);
    if (!graph) return;
    try {
      if (on) {
        graph.monitor.gain.value = monitorVolumeRef.current;
        graph.source.connect(graph.monitor);
        graph.monitor.connect(graph.ctx.destination);
        void graph.ctx.resume();
      } else {
        graph.source.disconnect(graph.monitor);
        graph.monitor.disconnect();
      }
    } catch {
      // 节点在切换瞬间可能已被清理
    }
  }, []);

  const startTest = useCallback(async () => {
    if (micOnRef.current || busy || testOn) return;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md || typeof md.getUserMedia !== 'function') {
      setError('当前环境不支持麦克风测试');
      return;
    }
    setBusy(true);
    setError('');
    const run = ++runRef.current;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      const deviceId = micDeviceId.trim();
      stream = await md.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: micProcessing.echoCancellation,
          noiseSuppression: micProcessing.noiseSuppression,
          autoGainControl: micProcessing.autoGainControl,
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
      });
      if (run !== runRef.current || micOnRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      ctx = createAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      const monitor = ctx.createGain();
      monitor.gain.value = monitorVolumeRef.current;
      source.connect(analyser);
      const graph: MicTestGraph = { stream, ctx, source, analyser, monitor, raf: null };
      graphRef.current = graph;
      const data = new Float32Array(analyser.fftSize);
      let smoothed = 0;
      let lastPaint = 0;
      const tick = (now: number) => {
        if (graphRef.current !== graph) return;
        analyser.getFloatTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const value = Math.abs(data[i]);
          if (value > peak) peak = value;
        }
        // 平滑下落、立即跟上上升，并限制在 0–1（最高 100%）。
        const clamped = Math.min(1, Math.max(0, peak));
        smoothed = Math.max(clamped, smoothed * 0.85);
        if (now - lastPaint > 50) {
          lastPaint = now;
          setLevel(Math.round(smoothed * 1000) / 1000);
        }
        graph.raf = requestAnimationFrame(tick);
      };
      graph.raf = requestAnimationFrame(tick);
      if (ctx.state === 'suspended') await ctx.resume();
      if (run !== runRef.current || micOnRef.current) {
        cleanupGraph();
        return;
      }
      if (monitorOnRef.current) applyMonitor(true);
      setTestOn(true);
    } catch (e) {
      stream?.getTracks().forEach((track) => track.stop());
      if (ctx && !graphRef.current) void ctx.close();
      if (graphRef.current) cleanupGraph();
      if (run === runRef.current) setError(describeMicTestError(e));
    } finally {
      setBusy(false);
    }
  }, [applyMonitor, busy, cleanupGraph, micDeviceId, micOnRef, micProcessing, testOn]);

  const changeMonitorVolume = useCallback((raw: number | number[] | undefined) => {
    const value = Array.isArray(raw) ? raw[0] : raw;
    const pct = Math.min(100, Math.max(0, Number(value ?? 0)));
    const volume = pct / 100;
    monitorVolumeRef.current = volume;
    setMonitorVolume(volume);
    const graph = graphRef.current;
    if (graph && monitorOnRef.current) {
      graph.monitor.gain.value = volume;
    }
  }, []);

  const active = micOn || testOn;
  const rawLevel = micOn ? micLevel : level;
  const displayLevel = Math.min(1, Math.max(0, Number.isFinite(rawLevel) ? rawLevel : 0));
  const pct = Math.round(displayLevel * 100);
  const volumePct = Math.round(monitorVolume * 100);
  const canMonitor = testOn && !micOn;

  return (
    <div className="us-section">
      <h4 className="us-section-title">麦克风测试</h4>
      <p className="us-desc">
        点击开始测试后才会请求麦克风权限；测试只在本机显示电平与试听，不会发送给其他用户。
        {micOn
          ? ' 当前正在语音通话开麦，已复用通话麦克风电平；为避免双开麦与回声，测试采集与试听暂不可用。'
          : ' 试听请佩戴耳机或调低音量，避免啸叫。'}
      </p>
      <div className="us-mic-test-head">
        <Button
          size="default"
          theme={testOn ? 'light' : 'solid'}
          type={testOn ? 'tertiary' : 'primary'}
          disabled={micOn || busy}
          onClick={() => {
            if (testOn) stopTest();
            else void startTest();
          }}
        >
          {busy ? '正在打开麦克风…' : testOn ? '停止测试' : '开始测试'}
        </Button>
        {active && (
          <span className="us-device-note" role="status">
            {micOn ? '正在复用通话麦克风电平' : '正在测试麦克风，不会发送到服务器'}
          </span>
        )}
      </div>

      <div className="us-mic-level-row">
        <div
          className="us-mic-level-track"
          role="meter"
          aria-label="麦克风输入电平"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div
            className="us-mic-level-fill"
            style={{ width: `${active ? pct : 0}%` }}
          />
        </div>
        <span className="us-mic-level-pct">{active ? pct : 0}%</span>
      </div>

      {canMonitor && (
        <div className="us-mic-monitor">
          <div className="us-mic-monitor-row">
            <div>
              <div className="us-device-label">试听</div>
              <p className="us-device-note">
                把麦克风声音从当前扬声器播放；默认音量 25%，请避免啸叫。试听不会发送给其他人。
              </p>
            </div>
            <Switch
              className="sh-notify-switch us-notify-switch"
              size="default"
              checked={monitorOn}
              onChange={(checked) => applyMonitor(checked)}
              aria-label="试听麦克风"
            />
          </div>
          <div className="us-mic-monitor-volume">
            <label className="us-device-label" htmlFor="us-mic-monitor-volume">
              试听音量
            </label>
            <div className="us-mic-monitor-slider">
              <Slider
                id="us-mic-monitor-volume"
                min={0}
                max={100}
                step={5}
                value={volumePct}
                onChange={changeMonitorVolume}
                aria-label="试听音量"
              />
              <span className="us-mic-level-pct">{volumePct}%</span>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="us-device-error" role="alert">
          {error}
        </div>
      )}
      <p className="us-device-note">
        输入处理或麦克风设备改变后，进行中的测试会自动停止，重新开始即可应用新设置。
      </p>
    </div>
  );
}
