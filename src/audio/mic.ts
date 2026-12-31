// 上行语音：麦克风 →（可选 RNNoise Worklet）→ 输入增益 → 采集 Worklet 攒 20ms
// → 自动说话检测 → WebCodecs 编成 Opus → 交给网关。

import captureWorkletUrl from './capture-worklet.js?url';
import rnnoiseWorkletUrl from './rnnoise/rnnoise-worklet.js?url';
import { DEFAULT_GAIN, clampGain } from './gain.ts';
import { createAudioContext } from './context.ts';
import {
  createMicInput,
  openMicStream,
  registerWorklet,
  type MicInputGraph,
} from './mic-input.ts';
import {
  allocateEpoch,
  canAcceptEncoded,
  canAcceptPcm,
  createGateState,
  revokeGate,
} from './mic-gate.ts';
import { nextEncodeTimestamp } from './mic-timing.ts';
import { framePeakFromPcm16, frameRmsFromPcm16, updateVad, VAD_TAIL_MS, VAD_THRESHOLD } from './mic-vad.ts';
import {
  classifyMicError,
  MicError,
  micError,
  normalizeMicProcessing,
  type MicErrorCode,
  type MicProcessingOptions,
  type NoiseMode,
  type NoiseReport,
} from './mic-processing.ts';
import { DEFAULT_MIC_PROCESSING, type MicMode } from '../protocol.ts';

export { VAD_THRESHOLD, VAD_TAIL_MS };

// WebCodecs 在 lib.dom 里已有类型声明，但运行时不一定存在（旧版 Safari、非安全上下文等），
// 所以按「可能缺失的构造器」取用，由 micCodecAvailable() 和 start() 里的守卫兜住。
const AudioEncoderCtor: typeof AudioEncoder | undefined = (
  globalThis as Record<string, unknown>
).AudioEncoder as typeof AudioEncoder | undefined;
const AudioDataCtor: typeof AudioData | undefined = (
  globalThis as Record<string, unknown>
).AudioData as typeof AudioData | undefined;

export const micCodecAvailable = () => !!AudioEncoderCtor && !!AudioDataCtor;

export interface MicSenderRnnoiseOptions {
  module: WebAssembly.Module;
  version: string;
}

export interface MicSenderOptions {
  rnnoise?: MicSenderRnnoiseOptions;
  onError?: (code: string, message: string) => void;
}

export interface MicStartInfo {
  effectiveMode: NoiseMode;
  noiseReport: NoiseReport;
  sampleRate: number;
}

interface CaptureWaiter {
  resolve: () => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class MicSender {
  private static nextSession = 0;
  private sessionId = 0;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private graph: MicInputGraph | null = null;
  private node: AudioWorkletNode | null = null;
  private encoder: AudioEncoder | null = null;
  private encoderToken = 0;
  private encoderEpoch = 0;
  private input: GainNode | null = null;
  private sink: GainNode | null = null;
  private volume = DEFAULT_GAIN;
  private ts = 0;
  private sending = false;
  private mode: MicMode = 'auto';
  private gate = createGateState(0);
  /** 自动模式的门现在开着没有（正在说话或还在尾音里）。 */
  private gateOpen = false;
  private lastLoud = -1e9;
  private stopped = true;
  private failed = false;
  private notifiedError = false;
  private failureCode: string = 'processor-error';
  private failureMessage = '';
  private pendingEpoch = 0;
  private captureWaiters = new Map<number, CaptureWaiter>();
  private onFrame: ((opus: Uint8Array) => void) | null = null;
  private onLevel: ((level: number) => void) | null = null;
  private onError: ((code: string, message: string) => void) | null = null;
  /** 当前实际建立的处理方式；未启动时为 null。 */
  effectiveMode: NoiseMode | null = null;

  /**
   * 打开采集。初始化期间禁发：调用方安装好守卫后，通过 setMode/setSending 按当前意图激活。
   * processing.noiseMode === 'rnnoise' 时必须传入已加载校验的 WASM 模块。
   */
  async start(
    onFrame: (opus: Uint8Array) => void,
    onLevel?: (level: number) => void,
    deviceId = '',
    processing: MicProcessingOptions = DEFAULT_MIC_PROCESSING,
    options: MicSenderOptions = {},
  ): Promise<MicStartInfo> {
    this.stop();
    this.stopped = false;
    this.failed = false;
    this.notifiedError = false;
    this.failureCode = 'processor-error';
    this.failureMessage = '';
    this.sessionId = ++MicSender.nextSession;
    this.gate = createGateState(this.sessionId);
    this.onFrame = onFrame;
    this.onLevel = onLevel ?? null;
    this.onError = options.onError ?? null;
    this.sending = false;
    this.volume = DEFAULT_GAIN;
    this.effectiveMode = null;

    const Encoder = AudioEncoderCtor;
    const AudioDataImpl = AudioDataCtor;
    if (!Encoder || !AudioDataImpl) {
      throw micError('unsupported', '当前浏览器不支持 WebCodecs 音频编码');
    }
    const normalized = normalizeMicProcessing(processing);
    const mode = normalized.noiseMode;
    if (mode === 'rnnoise' && !options.rnnoise) {
      throw micError('asset-fetch', 'RNNoise 模块尚未加载');
    }
    try {
      const opened = await openMicStream({
        mode,
        processing: normalized,
        deviceId,
      });
      if (this.stopped) {
        opened.stream.getTracks().forEach((t) => t.stop());
        throw micError('cancelled');
      }
      this.stream = opened.stream;
      const ctx = createAudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      this.ctx = ctx;
      if (ctx.sampleRate !== 48000) {
        throw micError('unsupported', `当前音频上下文采样率 ${ctx.sampleRate}，无法提供 48 kHz`);
      }
      const session = this.sessionId;
      const graph = await createMicInput({
        ctx,
        stream: opened.stream,
        mode,
        rnnoise:
          mode === 'rnnoise' && options.rnnoise
            ? {
                module: options.rnnoise.module,
                version: options.rnnoise.version,
                workletUrl: rnnoiseWorkletUrl,
                sessionId: String(session),
              }
            : undefined,
        onProcessorError: (code, message) => this.handleProcessorError(session, code, message),
      });
      if (this.failed) throw micError(this.failureCode as MicErrorCode, this.failureMessage);
      if (this.stopped) {
        graph.dispose();
        throw micError('cancelled');
      }
      this.graph = graph;
      await registerWorklet(ctx, captureWorkletUrl);
      if (this.failed) throw micError(this.failureCode as MicErrorCode, this.failureMessage);
      if (this.stopped) throw micError('cancelled');

      const input = ctx.createGain();
      input.gain.value = this.volume;
      this.input = input;
      const node = new AudioWorkletNode(ctx, 'huixiang-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      this.node = node;
      const sink = ctx.createGain();
      sink.gain.value = 0;
      this.sink = sink;
      graph.output.connect(input);
      input.connect(node);
      node.connect(sink);
      sink.connect(ctx.destination);

      node.port.onmessage = (event) => this.onCaptureMessage(session, event.data as unknown);
      if (ctx.state === 'suspended') await ctx.resume();
      if (this.failed) throw micError(this.failureCode as MicErrorCode, this.failureMessage);
      if (this.stopped) throw micError('cancelled');
      this.effectiveMode = mode;
      return { effectiveMode: mode, noiseReport: opened.noiseReport, sampleRate: ctx.sampleRate };
    } catch (e) {
      this.stop();
      if (e instanceof MicError) throw e;
      throw micError(classifyMicError(e, 'device'), e instanceof Error ? e.message : String(e));
    }
  }

  private isSession(session: number): boolean {
    return !this.stopped && this.sessionId === session;
  }

  private handleProcessorError(session: number, code: string, message: string): void {
    if (!this.isSession(session)) return;
    this.fail(code, message);
  }

  private fail(code: string, message?: string): void {
    if (this.stopped || this.failed) return;
    this.failed = true;
    this.failureCode =
      code === 'encoder-error' ||
      code === 'abi-mismatch' ||
      code === 'unsupported' ||
      code === 'processor-error'
        ? code
        : 'processor-error';
    this.failureMessage = message ?? code;
    this.sending = false;
    this.gateOpen = false;
    revokeGate(this.gate);
    this.pendingEpoch = 0;
    this.rejectCaptureWaiters(micError('processor-error'));
    this.closeEncoder();
    this.postDisarm();
    this.graph?.pause();
    if (!this.notifiedError) {
      this.notifiedError = true;
      this.onError?.(this.failureCode, message ?? this.failureMessage);
    }
  }

  /** 关闭采集许可并立即作废旧批次：晚到的 PCM 与编码结果全部丢弃。 */
  private postDisarm(): void {
    try {
      this.node?.port.postMessage({ type: 'disarm' });
    } catch {
      // 端口可能已关闭
    }
  }

  private postCaptureArm(epoch: number): Promise<void> {
    const node = this.node;
    if (!node) return Promise.reject(micError('processor-error', 'capture node missing'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.captureWaiters.delete(epoch);
        reject(micError('processor-error', 'capture arm timeout'));
      }, 1000);
      this.captureWaiters.set(epoch, { resolve, reject, timer });
      node.port.postMessage({ type: 'arm', epoch });
    });
  }

  private rejectCaptureWaiters(error: Error): void {
    for (const [epoch, waiter] of this.captureWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
      this.captureWaiters.delete(epoch);
    }
  }

  private onCaptureMessage(session: number, data: unknown): void {
    if (!this.isSession(session) || this.failed || !this.sending) return;
    if (!data || typeof data !== 'object') return;
    const msg = data as Record<string, unknown>;
    if (msg.type === 'armed') {
      const epoch = Number(msg.epoch);
      const waiter = this.captureWaiters.get(epoch);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.captureWaiters.delete(epoch);
      if (msg.ok === false) waiter.reject(micError('processor-error', 'capture arm rejected'));
      else waiter.resolve();
      return;
    }
    if (msg.type !== 'pcm') return;
    const pcm = msg.pcm;
    const epoch = Number(msg.epoch);
    if (!(pcm instanceof ArrayBuffer) || pcm.byteLength !== 1920) return;
    if (!canAcceptPcm(this.gate, epoch)) return;
    const view = new Int16Array(pcm);
    const rms = frameRmsFromPcm16(view);
    const peak = framePeakFromPcm16(view);
    const now = performance.now();
    if (this.mode === 'auto') {
      const next = updateVad({ gateOpen: this.gateOpen, lastLoud: this.lastLoud }, rms, now, this.mode);
      this.gateOpen = next.gateOpen;
      this.lastLoud = next.lastLoud;
    } else {
      this.gateOpen = true;
    }
    this.onLevel?.(peak);
    if (!this.transmitting) return;
    if (!this.encoder || this.encoderEpoch !== this.gate.armedEpoch) return;
    const AudioDataImpl = AudioDataCtor;
    if (!AudioDataImpl) return;
    try {
      const dataImpl = new AudioDataImpl({
        format: 's16',
        sampleRate: 48000,
        numberOfFrames: 960,
        numberOfChannels: 1,
        timestamp: this.ts,
        data: pcm,
      });
      this.encoder.encode(dataImpl);
      dataImpl.close();
      this.ts = nextEncodeTimestamp(this.ts);
    } catch {
      this.fail('encoder-error', 'encode failed');
    }
  }

  private createEncoder(epoch: number): boolean {
    this.closeEncoder();
    const Encoder = AudioEncoderCtor;
    if (!Encoder) return false;
    const session = this.sessionId;
    const token = ++this.encoderToken;
    let enc: AudioEncoder | null = null;
    try {
      enc = new Encoder({
        output: (chunk: EncodedAudioChunk) => {
          if (this.encoder !== enc || this.encoderToken !== token) return;
          if (!canAcceptEncoded(this.gate, session, epoch)) return;
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          this.onFrame?.(bytes);
        },
        error: () => {
          if (this.encoder === enc && this.isSession(session)) this.fail('encoder-error', 'encoder error');
        },
      });
      enc.configure({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 1,
        bitrate: 40_000,
      });
    } catch {
      try {
        enc?.close();
      } catch {
        // 已关闭
      }
      return false;
    }
    this.encoder = enc;
    this.encoderEpoch = epoch;
    this.ts = 0;
    return true;
  }

  private closeEncoder(): void {
    const enc = this.encoder;
    this.encoder = null;
    this.encoderEpoch = 0;
    this.encoderToken++;
    try {
      enc?.close();
    } catch {
      // 已经关了
    }
  }

  /** 为新的有效意图分配发言批次：先让采集器接受新编号，再允许降噪器吸收新音频。 */
  private async beginEpoch(): Promise<void> {
    if (this.stopped || this.failed || !this.sending) return;
    const session = this.sessionId;
    const epoch = allocateEpoch(this.gate);
    this.pendingEpoch = epoch;
    if (!this.createEncoder(epoch)) {
      this.fail('encoder-error', 'encoder unavailable');
      return;
    }
    try {
      await this.postCaptureArm(epoch);
      if (!this.isSession(session) || !this.sending || this.pendingEpoch !== epoch) return;
      if (this.graph?.kind === 'rnnoise') {
        await this.graph.arm(epoch);
        if (!this.isSession(session) || !this.sending || this.pendingEpoch !== epoch) return;
      }
      this.gate.armedEpoch = epoch;
    } catch (e) {
      if (!this.isSession(session) || this.pendingEpoch !== epoch) return;
      const code = classifyMicError(e, 'processor');
      this.fail(code, e instanceof Error ? e.message : String(e));
    }
  }

  /** 打开或关闭采集许可。关闭是同步生效的：立即作废旧批次并停掉编码器。 */
  setSending(on: boolean): void {
    if (this.stopped || this.failed) return;
    if (on === this.sending && (on || this.gate.armedEpoch === 0)) return;
    if (on) {
      this.sending = true;
      this.gate.permitted = true;
      if (this.mode === 'auto') {
        this.gateOpen = false;
        this.lastLoud = -1e9;
      } else {
        this.gateOpen = true;
      }
      void this.beginEpoch();
      return;
    }
    this.sending = false;
    this.gateOpen = false;
    this.lastLoud = -1e9;
    this.pendingEpoch = 0;
    revokeGate(this.gate);
    this.rejectCaptureWaiters(micError('cancelled'));
    this.closeEncoder();
    this.postDisarm();
    const session = this.sessionId;
    if (this.graph?.kind === 'rnnoise') {
      this.graph.pause();
      void this.graph.reset().catch((e) => {
        if (this.isSession(session)) {
          this.fail(classifyMicError(e, 'processor'), e instanceof Error ? e.message : String(e));
        }
      });
    }
  }

  /**
   * 换说话方式。切到自动时先把门关上，等下一帧真的有人声再开；
   * 常开和按住说话直接放行。
   */
  setMode(mode: MicMode): void {
    this.mode = mode;
    if (mode === 'auto') {
      this.gateOpen = false;
      this.lastLoud = -1e9;
    } else {
      this.gateOpen = true;
    }
  }

  /** 上行音量：0 = 对方听不到，1 = 原始电平，2 = 放大一倍。 */
  setVolume(v: number): void {
    this.volume = clampGain(v);
    if (this.input && this.ctx) {
      this.input.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  get active() {
    return this.sending;
  }

  get healthy() {
    return !this.stopped && !this.failed;
  }

  /** 这一刻是否真的在往外发帧（自动模式下静音时是 false）。 */
  get transmitting() {
    return (
      !this.stopped &&
      !this.failed &&
      this.sending &&
      this.gate.permitted &&
      this.gate.armedEpoch !== 0 &&
      (this.mode !== 'auto' || this.gateOpen)
    );
  }

  stop(): void {
    if (this.stopped && !this.ctx && !this.stream && !this.graph && !this.node) return;
    this.stopped = true;
    this.sending = false;
    this.gateOpen = false;
    this.pendingEpoch = 0;
    revokeGate(this.gate);
    this.rejectCaptureWaiters(micError('cancelled'));
    this.closeEncoder();
    try {
      this.node?.port.postMessage({ type: 'disarm' });
      this.node?.disconnect();
      this.input?.disconnect();
      this.sink?.disconnect();
    } catch {
      // 已经断了
    }
    this.node = null;
    this.input = null;
    this.sink = null;
    try {
      this.graph?.dispose();
    } catch {
      // 已经释放
    }
    this.graph = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') void ctx.close();
    this.sessionId = 0;
    this.effectiveMode = null;
    this.onFrame = null;
    this.onLevel = null;
    this.onError = null;
  }
}

