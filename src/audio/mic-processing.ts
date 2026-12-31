// 麦克风降噪模式、媒体约束与错误分类。
// 这里保持纯逻辑，不依赖浏览器全局，便于用 node:test 直接验证。

export type NoiseMode = 'off' | 'native' | 'rnnoise';

/** 运行时与界面使用的一套降噪偏好；只保留一个降噪真值 noiseMode。 */
export interface MicProcessingOptions {
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseMode: NoiseMode;
}

/** 写入 localStorage 的兼容结构：旧版本会读取 noiseSuppression 布尔值。 */
export interface StoredMicProcessing extends MicProcessingOptions {
  noiseSuppression: boolean;
}

export const DEFAULT_MIC_PROCESSING: MicProcessingOptions = {
  echoCancellation: true,
  autoGainControl: true,
  noiseMode: 'native',
};

export const NOISE_MODES: readonly NoiseMode[] = ['off', 'native', 'rnnoise'];

export function isNoiseMode(value: unknown): value is NoiseMode {
  return value === 'off' || value === 'native' || value === 'rnnoise';
}

/**
 * 按开发书 2.2 的迁移表把任意输入归一化为 MicProcessingOptions。
 * - noiseMode 合法时优先，忽略冲突的旧字段
 * - 否则旧 noiseSuppression === false 视为关闭，其余一律浏览器降噪
 * - AEC / AGC 只要没有显式 false 就保持开启
 */
export function normalizeMicProcessing(raw: unknown): MicProcessingOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_MIC_PROCESSING };
  }
  const obj = raw as Record<string, unknown>;
  const echoCancellation = obj.echoCancellation !== false;
  const autoGainControl = obj.autoGainControl !== false;
  if (isNoiseMode(obj.noiseMode)) {
    return { echoCancellation, autoGainControl, noiseMode: obj.noiseMode };
  }
  return {
    echoCancellation,
    autoGainControl,
    noiseMode: obj.noiseSuppression === false ? 'off' : 'native',
  };
}

/** 读取并解析 localStorage 里的原始字符串；缺失、损坏都回到默认值。 */
export function parseStoredMicProcessing(rawText: string | null): MicProcessingOptions {
  if (rawText === null) return { ...DEFAULT_MIC_PROCESSING };
  try {
    return normalizeMicProcessing(JSON.parse(rawText));
  } catch {
    return { ...DEFAULT_MIC_PROCESSING };
  }
}

/** 一次性写入完整对象，并生成旧版本可读的兼容布尔值。 */
export function serializeMicProcessing(input: MicProcessingOptions): StoredMicProcessing {
  const v = normalizeMicProcessing(input);
  return {
    echoCancellation: v.echoCancellation,
    autoGainControl: v.autoGainControl,
    noiseMode: v.noiseMode,
    noiseSuppression: v.noiseMode !== 'off',
  };
}

/**
 * 生成 getUserMedia 的音频约束。
 * AI 模式严格请求 noiseSuppression: { exact: false }，绝不把这个兼容布尔值直传给 AI 采集。
 */
export function buildAudioConstraints(
  mode: NoiseMode,
  processing: Pick<MicProcessingOptions, 'echoCancellation' | 'autoGainControl'>,
  deviceId = '',
): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: Boolean(processing.echoCancellation),
    autoGainControl: Boolean(processing.autoGainControl),
    noiseSuppression: mode === 'rnnoise' ? { exact: false } : mode === 'native',
  };
  const id = deviceId.trim();
  if (id) constraints.deviceId = { exact: id };
  return constraints;
}

export type NoiseReport = 'on' | 'off' | 'unreported' | 'unsupported';

export interface NoiseCapabilityProbe {
  supportedConstraints?: MediaTrackSupportedConstraints;
  settings?: MediaTrackSettings;
  settingsError?: boolean;
}

export interface TrackProbe {
  getSupportedConstraints?: () => MediaTrackSupportedConstraints;
  getSettings?: () => MediaTrackSettings;
}

/** 读取浏览器对某条轨道降噪状态的实际报告；读取失败只算未报告，不当作设备丢失。 */
export function probeNoiseReport(track: TrackProbe | null | undefined): NoiseReport {
  if (!track) return 'unreported';
  try {
    const supported = track.getSupportedConstraints?.();
    if (supported && supported.noiseSuppression === false) return 'unsupported';
  } catch {
    // getSupportedConstraints 异常：继续尝试 getSettings，但结果按未报告/无法核验处理
  }
  try {
    const settings = track.getSettings?.();
    const value = settings?.noiseSuppression;
    if (value === true) return 'on';
    if (value === false) return 'off';
    return 'unreported';
  } catch {
    return 'unreported';
  }
}

/**
 * AI 模式启动前的核验：浏览器必须明确报告 noiseSuppression === false。
 * 支持但返回 true 属于双重降噪冲突；缺失或无法核验同样不启用 AI。
 */
export function verifyNativeNoiseOff(track: TrackProbe | null | undefined): {
  ok: boolean;
  report: NoiseReport;
  reason: 'native-ns-conflict' | 'native-ns-unverified' | null;
} {
  const report = probeNoiseReport(track);
  if (report === 'off') return { ok: true, report, reason: null };
  if (report === 'on') return { ok: false, report, reason: 'native-ns-conflict' };
  return { ok: false, report, reason: 'native-ns-unverified' };
}

/** 浏览器降噪的实际结果：明确报告开启才算 confirmed。 */
export function nativeNoiseResult(track: TrackProbe | null | undefined): {
  report: NoiseReport;
  confirmed: boolean;
  affected: boolean;
} {
  const report = probeNoiseReport(track);
  if (report === 'on') return { report, confirmed: true, affected: true };
  if (report === 'off' || report === 'unsupported') {
    return { report, confirmed: false, affected: false };
  }
  return { report, confirmed: false, affected: true };
}

export type MicErrorCode =
  | 'asset-fetch'
  | 'asset-timeout'
  | 'wasm-invalid'
  | 'abi-mismatch'
  | 'unsupported'
  | 'native-ns-conflict'
  | 'native-ns-unverified'
  | 'processor-error'
  | 'permission-denied'
  | 'device-missing'
  | 'device-busy'
  | 'encoder-error'
  | 'cancelled'
  | 'unknown';

export const MIC_ERROR_CODES: readonly MicErrorCode[] = [
  'asset-fetch',
  'asset-timeout',
  'wasm-invalid',
  'abi-mismatch',
  'unsupported',
  'native-ns-conflict',
  'native-ns-unverified',
  'processor-error',
  'permission-denied',
  'device-missing',
  'device-busy',
  'encoder-error',
  'cancelled',
  'unknown',
];

export class MicError extends Error {
  readonly code: MicErrorCode;

  constructor(code: MicErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'MicError';
    this.code = code;
  }
}

export function micError(code: MicErrorCode, message?: string): MicError {
  return new MicError(code, message);
}

export function errorCodeOf(e: unknown): MicErrorCode | null {
  if (e instanceof MicError) return e.code;
  if (e && typeof e === 'object') {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && (MIC_ERROR_CODES as readonly string[]).includes(code)) {
      return code as MicErrorCode;
    }
  }
  return null;
}

export type MicStage = 'model' | 'device' | 'encoder' | 'processor' | 'switch' | 'unknown';

/** 把浏览器异常、模型异常统一映射到稳定错误码，供回退与提示使用。 */
export function classifyMicError(e: unknown, stage: MicStage = 'unknown'): MicErrorCode {
  const explicit = errorCodeOf(e);
  if (explicit) return explicit;
  const name = e instanceof DOMException || e instanceof Error ? e.name : '';
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const constraint = (e as { constraint?: unknown } | null)?.constraint;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'permission-denied';
  }
  if (name === 'OverconstrainedError') {
    if (constraint === 'noiseSuppression' || /noiseSuppression/i.test(message)) {
      return 'native-ns-conflict';
    }
    return 'device-missing';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'device-missing';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'SourceUnavailableError') {
    return 'device-busy';
  }
  if (name === 'AbortError') return stage === 'processor' ? 'processor-error' : 'cancelled';
  if (name === 'EncodingError' || name === 'NotSupportedError') {
    return stage === 'encoder' ? 'encoder-error' : 'unsupported';
  }
  if (name === 'CompileError' || name === 'LinkError' || name === 'RuntimeError') {
    return message.toLowerCase().includes('import') || message.toLowerCase().includes('export')
      ? 'abi-mismatch'
      : 'wasm-invalid';
  }
  if (stage === 'encoder') return 'encoder-error';
  if (stage === 'processor') return 'processor-error';
  if (/timed?\s*out|timeout/i.test(message)) {
    return stage === 'model' ? 'asset-timeout' : 'unknown';
  }
  if (/fetch|network|404|http/i.test(message) && stage === 'model') return 'asset-fetch';
  return 'unknown';
}

/** 给用户看的简短说明；不泄露原始 PCM、设备名或内部堆栈。 */
export function describeMicErrorCode(code: MicErrorCode, mode: NoiseMode = 'native'): string {
  switch (code) {
    case 'asset-fetch':
    case 'asset-timeout':
      return 'AI 降噪资源加载失败';
    case 'wasm-invalid':
    case 'abi-mismatch':
      return '降噪组件版本不匹配';
    case 'unsupported':
      return '当前环境不支持该音频处理方式';
    case 'native-ns-conflict':
      return '无法关闭设备自带的浏览器降噪，已跳过 AI 降噪';
    case 'native-ns-unverified':
      return '无法确认浏览器降噪已关闭，未启用 AI 降噪';
    case 'processor-error':
      return 'AI 降噪处理出现异常';
    case 'permission-denied':
      return '没有麦克风权限';
    case 'device-missing':
      return '没有找到所选麦克风';
    case 'device-busy':
      return '麦克风正被其他程序占用';
    case 'encoder-error':
      return '语音编码器出现异常';
    case 'cancelled':
      return '操作已取消';
    default:
      return mode === 'rnnoise' ? 'AI 降噪处理失败' : '麦克风处理失败';
  }
}

/** 运行阶段：用户选择与真实生效状态分离。 */
export type MicPhase = 'idle' | 'preparing' | 'active' | 'fallback' | 'failed';

export interface MicRuntimeStatus {
  phase: MicPhase;
  preferredMode: NoiseMode;
  effectiveMode: NoiseMode | null;
  reason: MicErrorCode | null;
  /** 运行位置：通话或设置页试听；试听状态不覆盖通话状态。 */
  surface: 'call' | 'test' | null;
}

export function idleMicStatus(preferredMode: NoiseMode): MicRuntimeStatus {
  return { phase: 'idle', preferredMode, effectiveMode: null, reason: null, surface: null };
}

/** 把任意阶段切换映射成界面文案。 */
export function describeMicStatus(status: MicRuntimeStatus): string {
  switch (status.phase) {
    case 'idle':
      if (status.preferredMode === 'rnnoise') return '已选择 AI 降噪，下次开麦生效。';
      if (status.preferredMode === 'off') return '已选择关闭降噪，下次开麦生效。';
      return '已选择浏览器降噪，下次开麦生效。';
    case 'preparing':
      return status.effectiveMode === 'native'
        ? '正在准备 AI 降噪，当前仍使用浏览器降噪。'
        : '正在准备 AI 降噪…';
    case 'active':
      if (status.effectiveMode === 'rnnoise') return 'AI 降噪已开启，声音在本机处理。';
      if (status.effectiveMode === 'native') {
        return status.reason === 'native-ns-unverified'
          ? '已请求浏览器降噪，设备未报告状态。'
          : '浏览器降噪已开启。';
      }
      return '降噪已关闭。';
    case 'fallback':
      if (status.effectiveMode === 'native') {
        return status.reason === 'asset-timeout'
          ? 'AI 降噪加载超时，本次已切回浏览器降噪。'
          : status.reason === 'processor-error'
            ? 'AI 降噪处理异常，本次已切回浏览器降噪。'
          : 'AI 降噪加载失败，本次已切回浏览器降噪。';
      }
      if (status.effectiveMode === 'off') return 'AI 未启用，当前仍关闭降噪。';
      if (status.effectiveMode === 'rnnoise') return 'AI 降噪更新失败，当前仍使用原 AI 降噪。';
      return 'AI 降噪不可用，当前使用浏览器降噪。';
    case 'failed':
      return `${describeMicErrorCode(status.reason ?? 'unknown', status.preferredMode)}，麦克风已关闭。`;
  }
}

