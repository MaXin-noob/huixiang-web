// 通话与试听共用的麦克风输入图：
// - 统一生成媒体约束并核验降噪状态
// - 按模式创建 源 →（可选 RNNoise Worklet）→ 处理输出
// - 提供 arm/reset/activate/pause/dispose 生命周期，资源归属唯一

import {
  buildAudioConstraints,
  classifyMicError,
  MicError,
  micError,
  verifyNativeNoiseOff,
  type MicProcessingOptions,
  type NoiseMode,
  type NoiseReport,
} from './mic-processing.ts';
import { probeNoiseReport } from './mic-processing.ts';

const workletRegistrations = new WeakMap<AudioContext, Map<string, Promise<void>>>();

/** 同一 AudioContext 与模块 URL 只注册一次；失败时清掉记录，允许后续重试。 */
export function registerWorklet(ctx: AudioContext, url: string): Promise<void> {
  let map = workletRegistrations.get(ctx);
  if (!map) {
    map = new Map();
    workletRegistrations.set(ctx, map);
  }
  const existing = map.get(url);
  if (existing) return existing;
  const task = ctx.audioWorklet.addModule(url).catch((e) => {
    if (map?.get(url) === task) map.delete(url);
    throw micError(classifyMicError(e, 'processor'), e instanceof Error ? e.message : String(e));
  });
  map.set(url, task);
  return task;
}

export interface OpenedMic {
  stream: MediaStream;
  noiseReport: NoiseReport;
}

export interface OpenMicOptions {
  mode: NoiseMode;
  processing: Pick<MicProcessingOptions, 'echoCancellation' | 'autoGainControl'>;
  deviceId?: string;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
}

/**
 * 按模式申请麦克风流，并在 AI 模式核验浏览器降噪已明确关闭。
 * 核验失败会立即停止轨道并抛出 MicError（不当作设备丢失）。
 */
export async function openMicStream(options: OpenMicOptions): Promise<OpenedMic> {
  const md = options.mediaDevices ??
    (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
  if (!md || typeof md.getUserMedia !== 'function') {
    throw micError('unsupported', '当前环境不支持读取麦克风');
  }
  const constraints = buildAudioConstraints(options.mode, options.processing, options.deviceId ?? '');
  let stream: MediaStream;
  try {
    stream = await md.getUserMedia({ audio: constraints });
  } catch (e) {
    const code = classifyMicError(e, 'device');
    throw micError(code, e instanceof Error ? e.message : String(e));
  }
  if (options.mode !== 'rnnoise') {
    return { stream, noiseReport: probeNoiseReport(stream.getAudioTracks()[0]) };
  }
  const track = stream.getAudioTracks()[0];
  const check = verifyNativeNoiseOff(track);
  if (!check.ok) {
    stream.getTracks().forEach((t) => t.stop());
    throw micError(check.reason ?? 'native-ns-unverified', `noiseSuppression=${check.report}`);
  }
  return { stream, noiseReport: check.report };
}

export interface RnnoiseGraphSpec {
  module: WebAssembly.Module;
  version: string;
  workletUrl: string;
  sessionId: string;
  readyTimeoutMs?: number;
  ackTimeoutMs?: number;
}

export interface MicInputGraph {
  readonly kind: 'direct' | 'rnnoise';
  readonly stream: MediaStream;
  readonly source: MediaStreamAudioSourceNode;
  /** 处理后的输出端：直接模式是源节点，AI 模式是 RNNoise 节点。 */
  readonly output: AudioNode;
  readonly rnnoise: AudioWorkletNode | null;
  /** AI 节点就绪（含静音自检）后 resolve；失败 reject MicError。 */
  readonly ready: Promise<void>;
  /** 为一次新发言清空模型与缓冲并开始吸收；失败抛 MicError。 */
  arm(epoch: number): Promise<void>;
  /** 清空模型与缓冲并保持静音。 */
  reset(id?: number): Promise<void>;
  activate(): void;
  pause(): void;
  dispose(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface CreateMicInputOptions {
  ctx: AudioContext;
  stream: MediaStream;
  mode: NoiseMode;
  rnnoise?: RnnoiseGraphSpec;
  onProcessorError?: (code: string, message: string) => void;
}

/** 按当前模式建立输入图。AI 模式会等待 Worklet 就绪自检通过；调用方负责接线到增益/采集或分析器。 */
export async function createMicInput(options: CreateMicInputOptions): Promise<MicInputGraph> {
  const { ctx, stream, mode } = options;
  const source = ctx.createMediaStreamSource(stream);
  if (mode !== 'rnnoise') {
    let disposed = false;
    return {
      kind: 'direct',
      stream,
      source,
      output: source,
      rnnoise: null,
      ready: Promise.resolve(),
      arm: async () => {
        if (disposed) throw micError('cancelled');
      },
      reset: async () => {
        if (disposed) throw micError('cancelled');
      },
      activate: () => {},
      pause: () => {},
      dispose: () => {
        if (disposed) return;
        disposed = true;
        try {
          source.disconnect();
        } catch {
          // 已断开
        }
      },
    };
  }

  const spec = options.rnnoise;
  if (!spec) {
    source.disconnect();
    throw micError('asset-fetch', 'missing rnnoise graph spec');
  }
  if (ctx.sampleRate !== 48000) {
    source.disconnect();
    throw micError('unsupported', `sampleRate ${ctx.sampleRate}`);
  }
  let node: AudioWorkletNode | null = null;
  let disposed = false;
  let failed = false;
  let destroyed = false;
  const pending = new Map<string, Pending>();
  const readyTimeoutMs = spec.readyTimeoutMs ?? 3000;
  const ackTimeoutMs = spec.ackTimeoutMs ?? 2000;
  let readyResolve!: () => void;
  let readyReject!: (e: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  // 调用方会 await ready；防止未处理拒绝警告。
  ready.catch(() => undefined);

  const rejectAll = (error: Error) => {
    for (const [key, item] of pending) {
      clearTimeout(item.timer);
      item.reject(error);
      pending.delete(key);
    }
  };
  const fail = (code: string, message: string) => {
    if (failed || disposed) return;
    failed = true;
    const error = micError(
      code === 'abi-mismatch' || code === 'unsupported' || code === 'processor-error'
        ? code
        : 'processor-error',
      message,
    );
    readyReject(error);
    rejectAll(error);
    options.onProcessorError?.(error.code, message);
  };
  const waitFor = <T>(key: string, timeoutMs: number): Promise<T> => {
    if (failed) return Promise.reject(micError('processor-error'));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(key);
        fail('processor-error', `rnnoise ack timeout: ${key}`);
        reject(micError('processor-error', `rnnoise ack timeout: ${key}`));
      }, timeoutMs);
      pending.set(key, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
    });
  };
  const settle = (key: string, value?: unknown, error?: Error) => {
    const item = pending.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(key);
    if (error) item.reject(error);
    else item.resolve(value);
  };

  try {
    await registerWorklet(ctx, spec.workletUrl);
    if (disposed) throw micError('cancelled');
    node = new AudioWorkletNode(ctx, 'hx-rnnoise', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: {
        module: spec.module,
        version: spec.version,
        sessionId: spec.sessionId,
        sampleRate: ctx.sampleRate,
      },
    });
    node.onprocessorerror = () => fail('processor-error', 'AudioWorklet processorerror');
    node.port.onmessage = (event) => {
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        readyResolve();
      } else if (msg.type === 'error') {
        const rawCode = typeof msg.code === 'string' ? msg.code : 'processor-error';
        const code = rawCode === 'abi-mismatch' || rawCode === 'unsupported' ? rawCode : 'processor-error';
        fail(code, typeof msg.message === 'string' ? msg.message : code);
      } else if (msg.type === 'armed') {
        if (msg.ok === false) settle(`arm:${msg.epoch}`, undefined, micError('processor-error', 'arm rejected'));
        else settle(`arm:${msg.epoch}`, true);
      } else if (msg.type === 'reset-done') {
        if (msg.ok === false) settle(`reset:${msg.id}`, undefined, micError('processor-error', 'reset failed'));
        else settle(`reset:${msg.id}`, true);
      } else if (msg.type === 'disarmed') {
        settle(`disarm:${msg.epoch}`, true);
      }
    };
    await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(micError('processor-error', 'rnnoise worklet ready timeout')),
          readyTimeoutMs,
        );
        ready.then(
          () => clearTimeout(timer),
          () => clearTimeout(timer),
        );
      }),
    ]);
    if (disposed) throw micError('cancelled');
    source.connect(node);
  } catch (e) {
    disposed = true;
    failed = true;
    try {
      source.disconnect();
      node?.disconnect();
      if (node) {
        try {
          node.port.postMessage({ type: 'dispose' });
        } catch {
          // 节点可能还没建立端口
        }
      }
    } catch {
      // 清理尽力而为
    }
    if (e instanceof MicError) throw e;
    throw micError(classifyMicError(e, 'processor'), e instanceof Error ? e.message : String(e));
  }

  const rnnoiseNode = node;
  let resetSeq = 0;
  const graph: MicInputGraph = {
    kind: 'rnnoise',
    stream,
    source,
    output: rnnoiseNode,
    rnnoise: rnnoiseNode,
    ready,
    async arm(epoch: number) {
      if (disposed) throw micError('cancelled');
      if (failed) throw micError('processor-error');
      const key = `arm:${epoch}`;
      const wait = waitFor<boolean>(key, ackTimeoutMs);
      rnnoiseNode.port.postMessage({ type: 'arm', epoch });
      await wait;
    },
    async reset() {
      if (disposed) return;
      if (failed) throw micError('processor-error');
      const id = ++resetSeq;
      const key = `reset:${id}`;
      const wait = waitFor<boolean>(key, ackTimeoutMs);
      rnnoiseNode.port.postMessage({ type: 'reset', id });
      await wait;
    },
    activate() {
      if (!disposed && !failed) rnnoiseNode.port.postMessage({ type: 'activate' });
    },
    pause() {
      if (!disposed) rnnoiseNode.port.postMessage({ type: 'pause' });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      rejectAll(micError('cancelled'));
      try {
        source.disconnect();
        rnnoiseNode.disconnect();
        rnnoiseNode.port.onmessage = null;
        rnnoiseNode.onprocessorerror = null;
      } catch {
        // 节点可能已断开
      }
      if (!destroyed) {
        destroyed = true;
        try {
          rnnoiseNode.port.postMessage({ type: 'dispose' });
        } catch {
          // 端口已关闭
        }
      }
    },
  };
  return graph;
}

export { MicError };

