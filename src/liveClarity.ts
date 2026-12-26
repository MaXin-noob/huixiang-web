// 网页直播的清晰度档位（纯常量，不含任何 SDK）。
//
// 单独放一层，是为了让 UI 与 LiveKit 路径可以静态引用档位表，而把体积很大的
// @volcengine/rtc 留给「真的要开火山直播」时再动态 import —— 否则主包会被撑大几 MB。

/** 开播清晰度档位。 */
export type LiveClarity = '720p' | '1080p' | '2k';

export interface ClarityPreset {
  width: number;
  height: number;
  /** 编码码率上限，单位 Kbps。 */
  maxKbps: number;
  label: string;
}

export const CLARITY_PRESETS: Record<LiveClarity, ClarityPreset> = {
  '720p': { width: 1280, height: 720, maxKbps: 1500, label: '高清 720P' },
  '1080p': { width: 1920, height: 1080, maxKbps: 3000, label: '全高清 1080P' },
  '2k': { width: 2560, height: 1440, maxKbps: 6000, label: '超清 2K' },
};

export const LIVE_CLARITY_OPTIONS: { value: LiveClarity; label: string }[] = (
  ['720p', '1080p', '2k'] as LiveClarity[]
).map((value) => ({ value, label: CLARITY_PRESETS[value].label }));
