// 自动说话检测的纯函数：门限、600 ms 尾音与 s16 量化后的 RMS。
// RNNoise 返回的语音概率不直接开关麦克风，这里只认处理后 PCM 的 RMS。

import type { MicMode } from '../protocol.ts';

export const VAD_THRESHOLD = 0.015;
export const VAD_TAIL_MS = 600;

/** 与采集工作线程一致的 s16 量化：负数乘 0x8000，非负乘 0x7fff，截断取整。 */
export function quantizeSample(v: number): number {
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
  return Math.trunc(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
}

/** 从 960 点 s16 PCM 计算归一化 RMS。 */
export function frameRmsFromPcm16(view: Int16Array): number {
  if (!view.length) return 0;
  let sum = 0;
  for (let i = 0; i < view.length; i++) {
    const s = view[i] / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / view.length);
}

export function framePeakFromPcm16(view: Int16Array): number {
  let peak = 0;
  for (let i = 0; i < view.length; i++) {
    const a = Math.abs(view[i] / 32768);
    if (a > peak) peak = a;
  }
  return peak;
}

export interface VadState {
  gateOpen: boolean;
  lastLoud: number;
}

/**
 * 根据当前帧 RMS 与时刻更新自动门。
 * - 达到 0.015 即刷新最后说话时间
 * - 最后一次达标后保留满 600 ms（599/600 ms 仍开，601 ms 关）
 * - 非 auto 模式不设门
 */
export function updateVad(
  state: VadState,
  rms: number,
  now: number,
  mode: MicMode,
): VadState {
  if (mode !== 'auto') return { gateOpen: true, lastLoud: state.lastLoud };
  let lastLoud = state.lastLoud;
  if (rms >= VAD_THRESHOLD) lastLoud = now;
  return { gateOpen: now - lastLoud <= VAD_TAIL_MS, lastLoud };
}

