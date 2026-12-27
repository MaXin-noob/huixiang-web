// 上行语音：麦克风 → AudioWorklet 攒 20ms → WebCodecs 编成 Opus → 交给网关。
// 编码在浏览器做，服务端一个字节都不用碰，也就没有转码延迟。

import workletUrl from './capture-worklet.js?url';
import { DEFAULT_GAIN, clampGain } from './gain';
import { createAudioContext } from './context';
import { DEFAULT_MIC_PROCESSING, type MicMode, type MicProcessingOptions } from '../protocol';

/** 自动模式的门限：一帧的 RMS 超过它就算在说话。 */
export const VAD_THRESHOLD = 0.015;
/** 说完之后的尾音：这段时间内还继续发，避免句子中间的字被切掉。 */
export const VAD_TAIL_MS = 600;

// WebCodecs 在 lib.dom 里已有类型声明，但运行时不一定存在（旧版 Safari、非安全上下文等），
// 所以按「可能缺失的构造器」取用，由 micCodecAvailable() 和 start() 里的守卫兜住。
const AudioEncoderCtor: typeof AudioEncoder | undefined = (
  globalThis as Record<string, unknown>
).AudioEncoder as typeof AudioEncoder | undefined;
const AudioDataCtor: typeof AudioData | undefined = (
  globalThis as Record<string, unknown>
).AudioData as typeof AudioData | undefined;

export const micCodecAvailable = () => !!AudioEncoderCtor && !!AudioDataCtor;

export class MicSender {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private encoder: AudioEncoder | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  /** 采集增益：在源和工作节点之间，改的是编码前的 PCM。 */
  private input: GainNode | null = null;
  private sink: GainNode | null = null;
  private volume = DEFAULT_GAIN;
  private ts = 0;
  private sending = true;
  private mode: MicMode = 'auto';
  /** 自动模式的门现在开着没有（正在说话或还在尾音里）。 */
  private gateOpen = false;
  /** 最后一次「够响」的时刻；负数表示还没说过话。 */
  private lastLoud = -1e9;

  /**
   * 每 20ms 一帧 Opus 交给 [onFrame]；空数组表示这一帧没有声音可发。
   * deviceId 为空表示系统默认；给定具体设备时用 exact 约束，设备失效会报错交由调用方回退。
   * processing 控制浏览器原生回声消除 / 噪声抑制 / 自动增益。
   */
  async start(
    onFrame: (opus: Uint8Array) => void,
    onLevel?: (level: number) => void,
    deviceId = '',
    processing: MicProcessingOptions = DEFAULT_MIC_PROCESSING,
  ): Promise<void> {
    this.stop();

    // 调用方一般先问过 micCodecAvailable()，这里再兜一次：缺 API 时给个明确说法，
    // 顺便把构造器收窄成非 undefined，后面闭包里也能直接用。
    const Encoder = AudioEncoderCtor;
    const AudioDataImpl = AudioDataCtor;
    if (!Encoder || !AudioDataImpl) {
      throw new Error('当前浏览器不支持 WebCodecs 音频编码');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: processing.echoCancellation,
        noiseSuppression: processing.noiseSuppression,
        autoGainControl: processing.autoGainControl,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });

    const ctx = createAudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(workletUrl);

    this.source = ctx.createMediaStreamSource(this.stream);
    this.input = ctx.createGain();
    this.input.gain.value = this.volume;
    this.node = new AudioWorkletNode(ctx, 'huixiang-capture');
    // worklet 只有连到 destination 才会被处理；中间垫一个 0 音量的增益，免得麦克风从扬声器放出来
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.input);
    this.input.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(ctx.destination);

    this.encoder = new Encoder({
      output: (chunk: EncodedAudioChunk) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        onFrame(bytes);
      },
      error: () => {
        // 编码器出错就静音，不要让它反复抛
        this.sending = false;
      },
    });
    this.encoder.configure({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 1,
      bitrate: 40_000,
    });

    this.ts = 0;
    this.gateOpen = this.mode !== 'auto';
    this.lastLoud = -1e9;
    this.node.port.onmessage = (e) => {
      const pcm = e.data as ArrayBuffer;
      const view = new Int16Array(pcm);
      let peak = 0;
      let sum = 0;
      for (let i = 0; i < view.length; i++) {
        const s = view[i] / 32768;
        const a = Math.abs(s);
        if (a > peak) peak = a;
        sum += s * s;
      }
      // 自动模式：这一帧够响就刷新「最后说话时间」，尾音期内继续发。
      if (this.mode === 'auto') {
        const now = performance.now();
        if (Math.sqrt(sum / (view.length || 1)) >= VAD_THRESHOLD) this.lastLoud = now;
        this.gateOpen = now - this.lastLoud < VAD_TAIL_MS;
      }
      if (onLevel) onLevel(peak);
      if (!this.transmitting) return;
      try {
        const data = new AudioDataImpl({
          format: 's16',
          sampleRate: 48000,
          numberOfFrames: 960,
          numberOfChannels: 1,
          timestamp: this.ts,
          data: pcm,
        });
        this.encoder?.encode(data);
        data.close();
        this.ts += 20_000;
      } catch {
        this.sending = false;
      }
    };

    if (ctx.state === 'suspended') await ctx.resume();
    this.setSending(true);
  }

  /** 关掉采集但不释放麦克风：按住说话松开时用这个，省掉反复申请权限的开销。 */
  setSending(on: boolean) {
    this.sending = on;
    // 自动模式要一直听，不能把 worklet 也静音，否则检测不到下一句；
    // 按住说话松手时才真的把采集停掉。
    const listen = on || this.mode === 'auto';
    this.node?.port.postMessage(listen ? 'unmute' : 'mute');
  }

  /**
   * 换说话方式。切到自动时先把门关上，等下一帧真的有人声再开；
   * 常开和按住说话直接放行。
   */
  setMode(mode: MicMode) {
    this.mode = mode;
    this.gateOpen = mode !== 'auto';
    this.lastLoud = -1e9;
  }

  /**
   * 上行音量：0 = 对方听不到，1 = 原始电平，2 = 放大一倍。
   * 改的是编码前的 PCM，所以对方听到的就是这个音量，也连带影响自己的电平条。
   */
  setVolume(v: number) {
    this.volume = clampGain(v);
    if (this.input && this.ctx) {
      // 直接赋值会有「咔」的一下，20ms 斜坡过去
      this.input.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  get active() {
    return this.sending;
  }

  /** 这一刻是否真的在往外发帧（自动模式下静音时是 false）。 */
  get transmitting() {
    return this.sending && (this.mode !== 'auto' || this.gateOpen);
  }

  stop() {
    try {
      this.node?.port.postMessage('mute');
      this.node?.disconnect();
      this.source?.disconnect();
      this.input?.disconnect();
      this.sink?.disconnect();
    } catch {
      // 已经断了
    }
    this.node = null;
    this.source = null;
    this.input = null;
    this.sink = null;
    try {
      this.encoder?.close();
    } catch {
      // 已经关了
    }
    this.encoder = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close();
    this.ctx = null;
  }
}
