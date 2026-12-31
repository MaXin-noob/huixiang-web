// 每次实际提交编码的 20 ms 块时间戳步长（微秒）。
export const ENCODE_TIMESTAMP_STEP_US = 20_000;
export const CAPTURE_FRAMES = 960;
export const ENCODE_SAMPLE_RATE = 48_000;

export function nextEncodeTimestamp(current: number): number {
  return current + ENCODE_TIMESTAMP_STEP_US;
}

