// 自制的确定性合成测试样本（不含任何真实录音）：
// 48 kHz 单声道 2 秒，包含两段类语音谐波 + 持续底噪 + 短暂瞬态，用于原生/WASM 对照与降噪效果回归。

export const SAMPLE_RATE = 48000;
export const SAMPLE_SECONDS = 2;
export const SAMPLE_LENGTH = SAMPLE_RATE * SAMPLE_SECONDS;

export function makeSample(length = SAMPLE_LENGTH, sampleRate = SAMPLE_RATE) {
  const out = new Float32Array(length);
  let seed = 0x13579bdf;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  // 简单低通后的底噪，模拟风扇/空调的持续背景声。
  let lp = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const white = rand() * 2 - 1;
    lp = lp * 0.72 + white * 0.28;
    const noise = lp * 0.085 + white * 0.012;

    let speech = 0;
    const inFirst = t >= 0.2 && t <= 0.7;
    const inSecond = t >= 1.0 && t <= 1.6;
    if (inFirst || inSecond) {
      const local = inFirst ? t - 0.2 : t - 1.0;
      const dur = inFirst ? 0.5 : 0.6;
      const env = Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, local / dur)))) ** 0.6;
      const f0 = 132 + 14 * Math.sin(2 * Math.PI * 1.7 * t) + (t > 1.2 ? 18 : 0);
      let voice = 0;
      for (let k = 1; k <= 12; k++) {
        const formant =
          Math.exp(-(((k * f0 - 650) / 420) ** 2)) +
          0.6 * Math.exp(-(((k * f0 - 1500) / 520) ** 2));
        voice += (Math.sin(2 * Math.PI * k * f0 * t + k * 0.37) / k) * (0.35 + formant);
      }
      // 轻微擦音噪声，帮助检查句首/尾音是否被吞掉。
      const fricative = local < 0.08 || local > dur - 0.06 ? white * 0.05 : 0;
      speech = (voice * 0.13 + fricative) * env;
    }
    // 0.82s 附近一次短暂瞬态（类似碰桌），用于观察瞬态不是被当作语音持续放大。
    const transient = t > 0.82 && t < 0.84 ? Math.sin(2 * Math.PI * 900 * t) * 0.12 * (1 - (t - 0.82) / 0.02) : 0;
    const v = speech + noise + transient;
    out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return out;
}

export function float32ToBuffer(samples) {
  const buf = Buffer.allocUnsafe(samples.length * 4);
  for (let i = 0; i < samples.length; i++) buf.writeFloatLE(samples[i], i * 4);
  return buf;
}

export function bufferToFloat32(buf) {
  const out = new Float32Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

