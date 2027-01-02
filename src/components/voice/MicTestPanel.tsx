import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Slider, Switch } from '@douyinfe/semi-ui';
import { createAudioContext } from '../../audio/context';
import rnnoiseWorkletUrl from '../../audio/rnnoise/rnnoise-worklet.js?url';
import rnnoiseWasmUrl from '../../audio/rnnoise/rnnoise.wasm?url';
import { loadRnnoiseModule, rnnoiseAssetSpec } from '../../audio/rnnoise/loader.ts';
import { RNNOISE_MANIFEST } from '../../audio/rnnoise/manifest.ts';
import { createMicInput, openMicStream, type MicInputGraph } from '../../audio/mic-input.ts';
import {
  classifyMicError,
  describeMicErrorCode,
  describeMicStatus,
  errorCodeOf,
  micError,
  normalizeMicProcessing,
  type MicErrorCode,
  type MicProcessingOptions,
  type MicRuntimeStatus,
  type NoiseMode,
  type NoiseReport,
} from '../../audio/mic-processing.ts';
import '../settings/settings-page.css';

/** 试听默认音量：留足余量，避免一开就把扬声器推到啸叫。 */
const DEFAULT_MONITOR_VOLUME = 0.25;

interface MicTestGraph {
  stream: MediaStream;
  ctx: AudioContext;
  input: MicInputGraph;
  analyser: AnalyserNode;
  silentSink: GainNode;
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
  rnnoiseEnabled?: boolean;
}

function describeMicTestError(e: unknown): string {
  const code = errorCodeOf(e);
  if (code) {
    if (code === 'permission-denied') {
      return '没有麦克风权限，请在浏览器或系统设置中允许回响使用麦克风后重试';
    }
    if (code === 'device-missing') return '没有找到可用的麦克风';
    if (code === 'device-busy') return '麦克风正被其他程序占用，无法开始测试';
    if (code === 'native-ns-conflict' || code === 'native-ns-unverified') {
      return `${describeMicErrorCode(code, 'rnnoise')}，无法安全启用试听`;
    }
    return `麦克风测试失败：${describeMicErrorCode(code, 'rnnoise')}`;
  }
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
  rnnoiseEnabled = false,
}: MicTestPanelProps) {
  const [testOn, setTestOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState(0);
  const [monitorOn, setMonitorOn] = useState(false);
  const [monitorVolume, setMonitorVolume] = useState(DEFAULT_MONITOR_VOLUME);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<MicRuntimeStatus | null>(null);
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
      graph.input.dispose();
      graph.input.output.disconnect();
      graph.analyser.disconnect();
      graph.monitor.disconnect();
      graph.silentSink.disconnect();
    } catch {
      // 节点可能已经断开
    }
    graph.stream.getTracks().forEach((track) => track.stop());
    if (graph.ctx.state !== 'closed') void graph.ctx.close();
  }, []);

  const stopTest = useCallback(() => {
    cleanupGraph();
    setTestOn(false);
    setBusy(false);
    setMonitorOn(false);
    setLevel(0);
    setStatus(null);
    setError('');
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
    setStatus(null);
    setError('');
  }, [micOn, cleanupGraph]);

  // 输入处理或设备改变时，正在进行的测试用旧约束继续跑会误导用户，直接停掉让用户重开。
  const processingKey = `${micProcessing.noiseMode}|${micProcessing.echoCancellation}|${micProcessing.autoGainControl}|${micDeviceId}|${rnnoiseEnabled}`;
  const lastProcessingKeyRef = useRef(processingKey);
  useEffect(() => {
    if (lastProcessingKeyRef.current === processingKey) return;
    lastProcessingKeyRef.current = processingKey;
    if (!testOn && !busy) return;
    stopTest();
    setError('输入设置已更改，请重新开始测试。');
  }, [processingKey, testOn, busy, stopTest]);

  const applyMonitor = useCallback((on: boolean) => {
    const graph = graphRef.current;
    monitorOnRef.current = on;
    setMonitorOn(on);
    if (!graph) return;
    try {
      if (on) {
        graph.monitor.gain.value = monitorVolumeRef.current;
        // 监听必须来自处理后的输出，不能绕过 RNNoise 直接听原声。
        graph.input.output.connect(graph.monitor);
        graph.monitor.connect(graph.ctx.destination);
        void graph.ctx.resume();
      } else {
        graph.input.output.disconnect(graph.monitor);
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
    setStatus(null);
    const run = ++runRef.current;
    const cancelled = () => run !== runRef.current || micOnRef.current;
    const target = normalizeMicProcessing(micProcessing);
    const preferredMode: NoiseMode = target.noiseMode;
    const deviceId = micDeviceId.trim();
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let input: MicInputGraph | null = null;
    const cleanupLocal = () => {
      const localInput = input;
      input = null;
      if (localInput) {
        try {
          localInput.dispose();
        } catch {
          // 已释放
        }
      }
      const localStream = stream;
      stream = null;
      if (localStream) {
        try {
          localStream.getTracks().forEach((track) => track.stop());
        } catch {
          // 轨道可能已结束
        }
      }
      const localCtx = ctx;
      ctx = null;
      if (localCtx && localCtx.state !== 'closed') void localCtx.close();
    };
    try {
      let mode: NoiseMode = target.noiseMode;
      let rnnoise: { module: WebAssembly.Module; version: string } | undefined;
      let fallbackReason: MicErrorCode | null = null;
      let requireNativeConfirmed = false;
      let noiseReport: NoiseReport = 'unreported';
      const fallbackToNative = (code: MicErrorCode) => {
        mode = 'native';
        rnnoise = undefined;
        fallbackReason = code;
        requireNativeConfirmed = true;
      };
      if (mode === 'rnnoise') {
        try {
          if (
            !rnnoiseEnabled ||
            typeof WebAssembly === 'undefined' ||
            typeof AudioWorkletNode === 'undefined' ||
            window.isSecureContext === false
          ) {
            throw micError('unsupported', '当前环境不支持 AI 降噪');
          }
          const loaded = await loadRnnoiseModule(rnnoiseAssetSpec(rnnoiseWasmUrl));
          if (
            loaded.version !== RNNOISE_MANIFEST.version ||
            loaded.abiVersion !== RNNOISE_MANIFEST.abiVersion ||
            loaded.frameSize !== RNNOISE_MANIFEST.frameSize
          ) {
            throw micError('abi-mismatch', '降噪组件版本不匹配');
          }
          rnnoise = { module: loaded.module, version: loaded.version };
        } catch (e) {
          if (cancelled()) {
            cleanupLocal();
            return;
          }
          const code = (errorCodeOf(e) ?? classifyMicError(e, 'model')) as MicErrorCode;
          if (code === 'cancelled') return;
          fallbackToNative(code);
        }
      }
      if (cancelled()) {
        cleanupLocal();
        return;
      }
      ctx =
        mode === 'rnnoise'
          ? createAudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
          : createAudioContext();
      if (mode === 'rnnoise' && ctx.sampleRate !== 48000) {
        void ctx.close();
        ctx = createAudioContext();
        fallbackToNative('unsupported');
      }
      const openAttempt = async (attemptMode: NoiseMode) => {
        const opened = await openMicStream({
          mode: attemptMode,
          processing: target,
          deviceId,
        });
        return opened;
      };
      let opened;
      try {
        opened = await openAttempt(mode);
      } catch (e) {
        if (cancelled()) {
          cleanupLocal();
          return;
        }
        const code = (errorCodeOf(e) ?? classifyMicError(e, 'device')) as MicErrorCode;
        if (mode === 'rnnoise' && (code === 'native-ns-conflict' || code === 'native-ns-unverified')) {
          fallbackToNative(code);
          opened = await openAttempt('native');
        } else {
          throw e;
        }
      }
      stream = opened.stream;
      noiseReport = opened.noiseReport;
      if (cancelled()) {
        cleanupLocal();
        return;
      }
      if (requireNativeConfirmed && opened.noiseReport !== 'on') {
        throw micError('native-ns-unverified', '无法确认浏览器降噪已开启');
      }
      const attemptCreate = async (attemptMode: NoiseMode) => {
        return createMicInput({
          ctx: ctx!,
          stream: stream!,
          mode: attemptMode,
          rnnoise:
            attemptMode === 'rnnoise' && rnnoise
              ? {
                  module: rnnoise.module,
                  version: rnnoise.version,
                  workletUrl: rnnoiseWorkletUrl,
                  sessionId: `test-${run}`,
                }
              : undefined,
        });
      };
      try {
        input = await attemptCreate(mode);
      } catch (e) {
        if (cancelled()) {
          cleanupLocal();
          return;
        }
        const code = (errorCodeOf(e) ?? classifyMicError(e, 'processor')) as MicErrorCode;
        if (mode === 'rnnoise' && (code === 'processor-error' || code === 'abi-mismatch' || code === 'unsupported')) {
          fallbackToNative(code);
          // 释放 AI 输入图与旧轨道，重新核验并申请同一设备的浏览器降噪流。
          input?.dispose();
          input = null;
          stream.getTracks().forEach((track) => track.stop());
          stream = null;
          const retryOpened = await openAttempt('native');
          stream = retryOpened.stream;
          noiseReport = retryOpened.noiseReport;
          if (cancelled()) {
            cleanupLocal();
            return;
          }
          if (retryOpened.noiseReport !== 'on') {
            throw micError('native-ns-unverified', '无法确认浏览器降噪已开启');
          }
          input = await attemptCreate('native');
        } else {
          throw e;
        }
      }
      if (cancelled()) {
        cleanupLocal();
        return;
      }
      const graphInput = input;
      const graphStream = stream;
      const graphCtx = ctx;
      await graphInput.arm(1);
      if (cancelled()) {
        cleanupLocal();
        return;
      }
      const analyser = graphCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      const silentSink = graphCtx.createGain();
      silentSink.gain.value = 0;
      const monitor = graphCtx.createGain();
      monitor.gain.value = monitorVolumeRef.current;
      graphInput.output.connect(analyser);
      analyser.connect(silentSink);
      silentSink.connect(graphCtx.destination);
      const graph: MicTestGraph = {
        stream: graphStream,
        ctx: graphCtx,
        input: graphInput,
        analyser,
        silentSink,
        monitor,
        raf: null,
      };
      graphRef.current = graph;
      input = null;
      stream = null;
      ctx = null;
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
        const clamped = Math.min(1, Math.max(0, peak));
        smoothed = Math.max(clamped, smoothed * 0.85);
        if (now - lastPaint > 50) {
          lastPaint = now;
          setLevel(Math.round(smoothed * 1000) / 1000);
        }
        graph.raf = requestAnimationFrame(tick);
      };
      graph.raf = requestAnimationFrame(tick);
      if (graphCtx.state === 'suspended') await graphCtx.resume();
      if (cancelled()) {
        cleanupGraph();
        return;
      }
      if (monitorOnRef.current) applyMonitor(true);
      const effective: NoiseMode =
        mode === 'native' && (noiseReport === 'off' || noiseReport === 'unsupported')
          ? 'off'
          : mode;
      if (fallbackReason || mode !== preferredMode) {
        setStatus({
          phase: 'fallback',
          preferredMode,
          effectiveMode: effective,
          reason: fallbackReason,
          surface: 'test',
        });
      } else {
        const reason: MicErrorCode | null =
          mode !== 'native'
            ? null
            : noiseReport === 'unreported'
              ? 'native-ns-unverified'
              : noiseReport === 'off' || noiseReport === 'unsupported'
                ? 'native-ns-conflict'
                : null;
        setStatus({ phase: 'active', preferredMode, effectiveMode: effective, reason, surface: 'test' });
      }
      setTestOn(true);
    } catch (e) {
      if (graphRef.current) cleanupGraph();
      else cleanupLocal();
      if (!cancelled()) {
        const code = (errorCodeOf(e) ?? classifyMicError(e, 'device')) as MicErrorCode;
        setError(describeMicTestError(e));
        setStatus({
          phase: 'failed',
          preferredMode,
          effectiveMode: null,
          reason: code,
          surface: 'test',
        });
      }
    } finally {
      if (run === runRef.current) setBusy(false);
    }
  }, [applyMonitor, busy, cleanupGraph, micDeviceId, micProcessing, rnnoiseEnabled, testOn]);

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
        点击开始测试后才会请求麦克风权限；测试只在本机显示电平与试听，不会发送给其他用户。试听听到的是与通话相同位置的处理后声音（降噪之后、通话增益与编码之前）。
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
          {busy ? '正在准备麦克风…' : testOn ? '停止测试' : '开始测试'}
        </Button>
        {active && (
          <span className="us-device-note" role="status">
            {micOn ? '正在复用通话麦克风电平' : '正在测试麦克风，不会发送到服务器'}
          </span>
        )}
      </div>

      {status && (
        <div className="us-mic-status" role="status">
          {describeMicStatus(status)}
        </div>
      )}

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
                把处理后的麦克风声音从当前扬声器播放；默认音量 25%，请避免啸叫。试听不会发送给其他人。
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
          {monitorOn && (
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
          )}
        </div>
      )}

      {error && (
        <div className="us-device-error" role="alert">
          {error}
        </div>
      )}
      <p className="us-device-note">
        输入设置或麦克风设备改变后，进行中的测试会自动停止，重新开始即可应用新设置；默认不连接可听监听。
      </p>
    </div>
  );
}

