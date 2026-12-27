/**
 * 本机音频设备（麦克风 / 扬声器）的枚举与权限辅助。
 * 只在桌面客户端内启用设备选择；浏览器端不会调用这里的 getUserMedia。
 */

export interface AudioDeviceOption {
  id: string;
  /** 原始设备标签；未授权时可能为空串，由 UI 补占位名。 */
  label: string;
}

export interface AudioDeviceLists {
  inputs: AudioDeviceOption[];
  outputs: AudioDeviceOption[];
  /** 是否有设备缺少标签（通常表示还没拿到麦克风权限）。 */
  labelsMissing: boolean;
}

/** AudioContext.setSinkId 在 TS 的 lib.dom 里尚未收录，这里补一个窄类型。 */
export type SinkableAudioContext = AudioContext & {
  sinkId?: string;
  setSinkId?: (sinkId: string) => Promise<void>;
};

/** 当前环境是否支持通过 AudioContext.setSinkId 切换扬声器。 */
export function audioOutputSelectionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return false;
  return typeof (Ctor.prototype as SinkableAudioContext).setSinkId === 'function';
}

function deviceOption(d: MediaDeviceInfo, index: number): AudioDeviceOption {
  const kindLabel = d.kind === 'audioinput' ? '麦克风' : '扬声器';
  const label = (d.label ?? '').trim();
  return { id: d.deviceId.trim(), label: label || `${kindLabel} ${index + 1}` };
}

/**
 * 枚举音频输入 / 输出设备。过滤浏览器合成的「default」「communications」
 * 虚拟项，它们由 UI 里统一的「系统默认」（空值）代表。
 */
export async function enumerateAudioDevices(): Promise<AudioDeviceLists> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md || typeof md.enumerateDevices !== 'function') {
    throw new Error('当前环境不支持读取音频设备');
  }
  const all = await md.enumerateDevices();
  const inputs: AudioDeviceOption[] = [];
  const outputs: AudioDeviceOption[] = [];
  let labelsMissing = false;
  const seen = new Set<string>();
  let inputIndex = 0;
  let outputIndex = 0;
  for (const d of all) {
    if (d.kind !== 'audioinput' && d.kind !== 'audiooutput') continue;
    const rawId = (d.deviceId ?? '').trim();
    if (!(d.label ?? '').trim() || !rawId) labelsMissing = true;
    const id = rawId;
    if (!id || id === 'default' || id === 'communications') continue;
    const key = `${d.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (d.kind === 'audioinput') inputs.push(deviceOption(d, inputIndex++));
    else outputs.push(deviceOption(d, outputIndex++));
  }
  return { inputs, outputs, labelsMissing };
}

/** 申请一次麦克风权限（客户端已自动放行）以便拿到带标签的设备列表；拿到后立刻关闭临时流。 */
export async function requestAudioPermission(): Promise<void> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md || typeof md.getUserMedia !== 'function') {
    throw new Error('当前环境不支持申请麦克风权限');
  }
  const stream = await md.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
}

/** 把权限 / 枚举错误转成用户能看懂的提示。 */
export function describeAudioDeviceError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : e instanceof Error ? e.name : '';
  const msg = e instanceof Error ? e.message : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '麦克风权限被拒绝，无法读取设备名称；请在系统隐私设置中允许回响访问麦克风后重试';
  }
  if (name === 'NotFoundError') return '没有找到可用的音频设备';
  if (name === 'NotReadableError') return '音频设备被其他程序占用，暂时无法读取';
  if (msg) return msg;
  return '读取音频设备失败';
}
