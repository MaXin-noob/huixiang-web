import fs from 'node:fs';
import path from 'node:path';

export const SAMPLE_RATE = 48000;

const HOP = 240;
const COARSE_WINDOW = 480;
const FINE_HOP = 48;
const FINE_WINDOW = 144;
const CLIP_LEVEL = 0.999;
const SILENCE_RMS = 0.0008;
const SILENCE_PEAK = 0.002;
const MIN_GAP_MS = 70;
const MIN_TRUNCATION_MS = 40;
const LIMITS = Object.freeze({
  correlation: 0.58,
  coverage: 0.4,
  spectralSimilarity: 0.46,
  onsetCorrelation: 0.45,
  temporalConsistency: 0.8,
  score: 0.33,
});

function assertSamples(samples, name) {
  if (!(samples instanceof Float32Array)) {
    throw new TypeError(`${name} 必须是 Float32Array`);
  }
}

function assertAbsolutePath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new TypeError('WAV 路径必须是绝对路径');
  }
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function rmsOf(samples, start = 0, end = samples.length) {
  const length = end - start;
  if (length <= 0) return 0;
  let sum = 0;
  for (let index = start; index < end; index += 1) {
    const value = Number.isFinite(samples[index]) ? samples[index] : 0;
    sum += value * value;
  }
  return Math.sqrt(sum / length);
}

function peakOf(samples) {
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = Number.isFinite(samples[index]) ? Math.abs(samples[index]) : 0;
    if (value > peak) peak = value;
  }
  return peak;
}

function clippedCount(samples, start = 0, end = samples.length) {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    if (Math.abs(samples[index]) >= CLIP_LEVEL) count += 1;
  }
  return count;
}

function dbfs(rms) {
  if (!(rms > 1e-9)) return null;
  return 20 * Math.log10(rms);
}

export function readWav(file) {
  assertAbsolutePath(file);
  const buffer = fs.readFileSync(file);
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF'
    || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是有效的 RIFF/WAVE 文件');
  }

  let format = null;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > buffer.length) throw new Error('WAV 数据块越界');

    if (id === 'fmt ') {
      if (size < 16) throw new Error('WAV fmt 块无效');
      format = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        byteRate: buffer.readUInt32LE(body + 8),
        blockAlign: buffer.readUInt16LE(body + 12),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data' && dataOffset < 0) {
      dataOffset = body;
      dataSize = size;
    }
    offset = body + size + (size & 1);
  }

  if (!format || dataOffset < 0) throw new Error('WAV 缺少 fmt 或 data 块');
  if (format.audioFormat !== 1 || format.channels !== 1 || format.sampleRate !== SAMPLE_RATE
    || format.bitsPerSample !== 16 || format.blockAlign !== 2 || format.byteRate !== 96000) {
    throw new Error('仅支持 48 kHz 单声道 16 位 PCM WAV');
  }
  if (dataSize % 2 !== 0) throw new Error('WAV data 长度不是 16 位对齐');

  const samples = new Float32Array(dataSize / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = buffer.readInt16LE(dataOffset + index * 2) / 32768;
  }
  return samples;
}

export function writeWav(file, samples) {
  assertAbsolutePath(file);
  assertSamples(samples, 'samples');
  const dataSize = samples.length * 2;
  if (dataSize > 0xffffffff - 36) throw new RangeError('音频过大，超出 WAV 32 位长度上限');

  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(96000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let index = 0; index < samples.length; index += 1) {
    const value = Number.isFinite(samples[index]) ? samples[index] : 0;
    const scaled = value < 0 ? value * 32768 : value * 32767;
    const quantized = Math.max(-32768, Math.min(32767, Math.round(scaled)));
    buffer.writeInt16LE(quantized, 44 + index * 2);
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
}

function buildFrames(samples, hop = HOP, window = COARSE_WINDOW) {
  const count = Math.ceil(samples.length / hop);
  const rms = new Float64Array(count);

  for (let frame = 0; frame < count; frame += 1) {
    const start = frame * hop;
    const end = Math.min(samples.length, start + window);
    const length = end - start;
    if (length < 2) continue;

    let mean = 0;
    for (let index = start; index < end; index += 1) {
      mean += Number.isFinite(samples[index]) ? samples[index] : 0;
    }
    mean /= length;

    let sumSquares = 0;
    for (let index = start; index < end; index += 1) {
      const raw = Number.isFinite(samples[index]) ? samples[index] : 0;
      const centered = raw - mean;
      sumSquares += centered * centered;
    }

    rms[frame] = Math.sqrt(sumSquares / length);
  }

  return { rms };
}

function buildBandRms(samples, hop = HOP, window = COARSE_WINDOW) {
  const frameCount = Math.ceil(samples.length / hop);
  const blockCount = Math.max(1, frameCount);
  const blockPowers = Array.from(
    { length: 4 },
    () => new Float64Array(blockCount),
  );
  const coefficients = [300, 1200, 3500].map(
    (frequency) => 1 - Math.exp(-2 * Math.PI * frequency / SAMPLE_RATE),
  );
  let lowState = 0;
  let midState = 0;
  let highState = 0;

  for (let index = 0; index < samples.length; index += 1) {
    const sample = Number.isFinite(samples[index]) ? samples[index] : 0;
    lowState += coefficients[0] * (sample - lowState);
    midState += coefficients[1] * (sample - midState);
    highState += coefficients[2] * (sample - highState);
    const low = lowState;
    const mid = midState - lowState;
    const high = highState - midState;
    const air = sample - highState;
    const block = Math.min(blockCount - 1, Math.floor(index / hop));
    blockPowers[0][block] += low * low;
    blockPowers[1][block] += mid * mid;
    blockPowers[2][block] += high * high;
    blockPowers[3][block] += air * air;
  }

  const frameBlocks = Math.max(1, Math.round(window / hop));
  const bands = Array.from({ length: 4 }, () => new Float64Array(frameCount));
  for (let frame = 0; frame < frameCount; frame += 1) {
    const firstBlock = Math.min(blockCount - 1, frame);
    const lastBlock = Math.min(blockCount, firstBlock + frameBlocks);
    const count = Math.max(1, lastBlock - firstBlock);
    for (let band = 0; band < 4; band += 1) {
      let power = 0;
      for (let block = firstBlock; block < lastBlock; block += 1) {
        power += blockPowers[band][block];
      }
      bands[band][frame] = Math.sqrt(power / (count * hop));
    }
  }
  return bands;
}

function bandOverlapSimilarity(refShares, recShares) {
  let refTotal = 0;
  let recTotal = 0;
  for (let band = 0; band < 4; band += 1) {
    if (refShares[band] < 0.04) continue;
    refTotal += refShares[band];
    recTotal += recShares[band];
  }
  if (refTotal <= 1e-12 || recTotal <= 1e-12) return 0;
  let overlap = 0;
  for (let band = 0; band < 4; band += 1) {
    if (refShares[band] < 0.04) continue;
    overlap += Math.min(refShares[band] / refTotal, recShares[band] / recTotal);
  }
  return overlap;
}

function quantile(sorted, ratio) {
  if (sorted.length === 0) return 0;
  const position = (sorted.length - 1) * ratio;
  const lower = Math.floor(position);
  const upper = Math.min(sorted.length - 1, lower + 1);
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function estimateLevels(frames) {
  const sorted = Array.from(frames.rms).sort((left, right) => left - right);
  const p10 = quantile(sorted, 0.1);
  const p90 = quantile(sorted, 0.9);
  const peak = sorted.length ? sorted[sorted.length - 1] : 0;
  return {
    p10,
    p90,
    peak,
    threshold: Math.max(0.0012, p10 * 2, p90 * 0.06),
    sorted,
  };
}

function buildFeature(frames, levels) {
  const values = new Float64Array(frames.rms.length);
  const floor = levels.p10 > levels.p90 * 0.6 ? 0 : levels.p10;
  const floorAmp = Math.sqrt(floor);
  const gate = Math.max(0.0002, floor * 1.15);
  let power = 0;

  for (let index = 0; index < values.length; index += 1) {
    const frameRms = frames.rms[index];
    if (frameRms < gate) continue;
    const value = Math.sqrt(frameRms) - floorAmp;
    if (value > 0) {
      values[index] = value;
      power += value * value;
    }
  }
  return { values, power, floor };
}

function positiveDerivative(values) {
  const derivative = new Float64Array(values.length);
  for (let index = 1; index < values.length; index += 1) {
    derivative[index] = Math.max(0, values[index] - values[index - 1]);
  }
  return derivative;
}

function correlationAt(reference, received, lag, start, end, rangePower, minOverlap) {
  const refLength = reference.length;
  const recLength = received.length;
  const first = Math.max(start, 0, -lag);
  const last = Math.min(end, refLength, recLength - lag);
  if (last - first < minOverlap) return null;

  let dot = 0;
  let refPower = 0;
  let recPower = 0;
  for (let index = first; index < last; index += 1) {
    const refValue = reference[index];
    const recValue = received[index + lag];
    dot += refValue * recValue;
    refPower += refValue * refValue;
    recPower += recValue * recValue;
  }

  const cosine = refPower > 1e-12 && recPower > 1e-12
    ? dot / Math.sqrt(refPower * recPower)
    : 0;
  const coverage = rangePower > 1e-12 ? Math.min(1, refPower / rangePower) : 0;
  return { lag, cosine, coverage, quality: cosine * (0.6 + 0.4 * coverage) };
}

function searchBestLag(refFeature, recFeature, start, end, minOverlap) {
  const reference = refFeature.values;
  const received = recFeature.values;
  let rangePower = 0;
  for (let index = start; index < end; index += 1) rangePower += reference[index] ** 2;
  if (rangePower <= 1e-12) return null;

  const dMin = -(end - minOverlap);
  const dMax = received.length - start - minOverlap;
  const stride = Math.max(1, Math.floor(Math.max(reference.length, received.length) / 2000));
  let best = null;

  const consider = (lag) => {
    const candidate = correlationAt(
      reference, received, lag, start, end, rangePower, minOverlap,
    );
    if (!candidate) return;
    if (!best || candidate.quality > best.quality + 1e-7
      || (Math.abs(candidate.quality - best.quality) <= 1e-7 && candidate.lag < best.lag)) {
      best = candidate;
    }
  };

  for (let lag = dMin; lag <= dMax; lag += stride) consider(lag);
  if (best) {
    const center = best.lag;
    for (let delta = -stride; delta <= stride; delta += 1) {
      const lag = center + delta;
      if (lag >= dMin && lag <= dMax) consider(lag);
    }
  }
  return best;
}

function refineOffset(reference, received, coarseOffset, refFeature, recFeature) {
  if (reference.length > SAMPLE_RATE * 30 || received.length > SAMPLE_RATE * 30) {
    return coarseOffset;
  }
  const fineRefFrames = buildFrames(reference, FINE_HOP, FINE_WINDOW);
  const fineRecFrames = buildFrames(received, FINE_HOP, FINE_WINDOW);
  const fineRef = buildFeature(fineRefFrames, estimateLevels(fineRefFrames));
  const fineRec = buildFeature(fineRecFrames, estimateLevels(fineRecFrames));
  const minOverlap = Math.max(3, Math.floor(Math.min(
    refFeature.values.length, recFeature.values.length,
  ) * 0.25));
  const rangePower = fineRef.power;
  if (rangePower <= 1e-12) return coarseOffset;

  const center = Math.round(coarseOffset / FINE_HOP);
  let bestLag = null;
  let bestAdjusted = -Infinity;
  for (let delta = -4; delta <= 4; delta += 1) {
    const lag = center + delta;
    const candidate = correlationAt(
      fineRef.values, fineRec.values, lag, 0, fineRef.values.length, rangePower, minOverlap,
    );
    if (!candidate) continue;
    const adjusted = candidate.quality - Math.abs(delta) * 0.0002;
    if (adjusted > bestAdjusted + 1e-7 || (Math.abs(adjusted - bestAdjusted) <= 1e-7
      && (bestLag === null || lag < bestLag))) {
      bestAdjusted = adjusted;
      bestLag = lag;
    }
  }
  return bestLag === null ? coarseOffset : bestLag * FINE_HOP;
}

function measureSpectralSimilarity(refFrames, recFrames, refBands, recBands,
  lag, refLevels, recLevels, gapRanges, insertMode) {
  const strongRef = Math.max(refLevels.threshold, refLevels.p90 * 0.2);
  const ratios = [];
  for (let index = 0; index < refFrames.rms.length; index += 1) {
    if (refFrames.rms[index] < strongRef) continue;
    const target = mappedIndex(index, lag, gapRanges, insertMode);
    if (target < 0 || target >= recFrames.rms.length) continue;
    if (recFrames.rms[target] > recLevels.p10 * 1.5) {
      ratios.push(recFrames.rms[target] / refFrames.rms[index]);
    }
  }
  ratios.sort((left, right) => left - right);
  const gain = ratios.length > 0 ? ratios[Math.floor(ratios.length / 2)] : 0;

  let totalWeight = 0;
  let compared = 0;
  const refShares = [0, 0, 0, 0];
  const recShares = [0, 0, 0, 0];
  for (let index = 0; index < refFrames.rms.length; index += 1) {
    const target = mappedIndex(index, lag, gapRanges, insertMode);
    if (target < 0 || target >= recFrames.rms.length) continue;
    const refRms = refFrames.rms[index];
    const recRms = recFrames.rms[target];
    if (refRms < strongRef || gain <= 0 || recRms < refRms * gain * 0.35) continue;
    const refBandPower = refBands.map((band) => band[index] ** 2);
    const recBandPower = recBands.map((band) => band[target] ** 2);
    const refTotal = refBandPower.reduce((sum, value) => sum + value, 0);
    const recTotal = recBandPower.reduce((sum, value) => sum + value, 0);
    if (refTotal <= 1e-12 || recTotal <= 1e-12) continue;
    const weight = refRms * refRms;
    totalWeight += weight;
    for (let band = 0; band < 4; band += 1) {
      refShares[band] += (refBandPower[band] / refTotal) * weight;
      recShares[band] += (recBandPower[band] / recTotal) * weight;
    }
    compared += 1;
  }
  let similarity = null;
  if (totalWeight > 0) {
    similarity = bandOverlapSimilarity(
      refShares.map((value) => value / totalWeight),
      recShares.map((value) => value / totalWeight),
    );
  }
  return {
    similarity,
    compared,
  };
}

function findDuplicates(refFeature, recFeature, chosenLag, minOverlap, bestCorrelation) {
  const reference = refFeature.values;
  const received = recFeature.values;
  const totalPower = refFeature.power;
  if (totalPower <= 1e-12) return [];

  const separation = Math.max(
    30,
    Math.min(80, Math.round(reference.length * 0.15)),
  );
  const stride = Math.max(1, Math.floor(Math.max(reference.length, received.length) / 2000));
  const minimumCorrelation = Math.max(0.68, bestCorrelation * 0.88);
  const peaks = [];

  for (let lag = -(reference.length - minOverlap);
    lag <= received.length - minOverlap; lag += stride) {
    if (Math.abs(lag - chosenLag) < separation) continue;
    const candidate = correlationAt(
      reference, received, lag, 0, reference.length, totalPower, minOverlap,
    );
    if (!candidate || candidate.coverage < 0.65 || candidate.cosine < minimumCorrelation) {
      continue;
    }
    if (stride > 1) {
      let refined = candidate;
      for (let delta = -stride; delta <= stride; delta += 1) {
        const neighborLag = lag + delta;
        if (delta === 0 || Math.abs(neighborLag - chosenLag) < separation) continue;
        const neighbor = correlationAt(
          reference, received, neighborLag, 0, reference.length, totalPower, minOverlap,
        );
        if (neighbor && neighbor.quality > refined.quality) refined = neighbor;
      }
      peaks.push(refined);
    } else {
      peaks.push(candidate);
    }
  }

  peaks.sort((left, right) => right.quality - left.quality || left.lag - right.lag);
  const selected = [];
  for (const peak of peaks) {
    if (selected.some((item) => Math.abs(item.lag - peak.lag) < separation)) continue;
    selected.push(peak);
    if (selected.length >= 4) break;
  }
  return selected
    .sort((left, right) => left.lag - right.lag)
    .map((peak) => ({
      offsetMs: round(peak.lag * HOP * 1000 / SAMPLE_RATE, 1),
      score: round(clamp01(peak.cosine * (0.7 + 0.3 * peak.coverage)), 4),
    }));
}

function findGapRanges(recFrames, recLevels, refFrames, refLevels, lag) {
  if (recFrames.rms.length === 0 || refFrames.rms.length === 0) return [];
  const cappedFloor = Math.min(recLevels.p10 * 1.8, recLevels.p90 * 0.25);
  const quietThreshold = Math.max(
    0.001,
    cappedFloor,
    recLevels.p90 * 0.035,
  );
  const quiet = new Uint8Array(recFrames.rms.length);
  for (let index = 0; index < quiet.length; index += 1) {
    if (recFrames.rms[index] <= quietThreshold) quiet[index] = 1;
  }
  for (let index = 1; index < quiet.length - 1; index += 1) {
    if (!quiet[index] && quiet[index - 1] && quiet[index + 1]) quiet[index] = 1;
  }

  const runs = [];
  let runStart = -1;
  for (let index = 0; index <= quiet.length; index += 1) {
    const isQuiet = index < quiet.length && quiet[index] === 1;
    if (isQuiet && runStart < 0) runStart = index;
    if (!isQuiet && runStart >= 0) {
      if ((index - runStart) * HOP * 1000 / SAMPLE_RATE >= MIN_GAP_MS - 10) {
        runs.push([runStart, index]);
      }
      runStart = -1;
    }
  }

  const gaps = [];
  for (const [start, end] of runs) {
    let firstActive = -1;
    let lastActive = -1;
    let activeCount = 0;
    for (let frame = start; frame < end; frame += 1) {
      const refIndex = frame - lag;
      if (refIndex < 0 || refIndex >= refFrames.rms.length) continue;
      if (refFrames.rms[refIndex] < refLevels.threshold) continue;
      if (firstActive < 0) firstActive = frame;
      lastActive = frame;
      activeCount += 1;
    }
    const gapStart = firstActive;
    const gapEnd = lastActive + 1;
    if (firstActive < 0
      || (gapEnd - gapStart) * HOP * 1000 / SAMPLE_RATE < MIN_GAP_MS
      || activeCount < Math.ceil((gapEnd - gapStart) * 0.5)) {
      continue;
    }
    gaps.push({ startFrame: gapStart, endFrame: gapEnd });
  }
  return gaps;
}

function formatGaps(gaps) {
  return gaps.map((gap) => ({
    startMs: round(gap.startFrame * HOP * 1000 / SAMPLE_RATE, 1),
    endMs: round(gap.endFrame * HOP * 1000 / SAMPLE_RATE, 1),
  }));
}

function mappedIndex(index, lag, gaps, insertMode) {
  let shift = 0;
  const base = index + lag;
  if (insertMode) {
    for (const gap of gaps) {
      const gapLength = gap.endFrame - gap.startFrame;
      if (base + shift >= gap.startFrame) shift += gapLength;
    }
  }
  return base + shift;
}

function evaluateMapping(refFeature, recFeature, refDerivative, recDerivative,
  refBands, recBands, lag, gaps, insertMode) {
  const ref = refFeature.values;
  const rec = recFeature.values;
  let refPower = 0;
  let recPower = 0;
  let envDot = 0;
  let recMatchedPower = 0;
  let refDerPower = 0;
  let recDerPower = 0;
  let derDot = 0;

  for (let index = 0; index < ref.length; index += 1) {
    const target = mappedIndex(index, lag, gaps, insertMode);
    if (target < 0 || target >= rec.length) continue;
    const rv = ref[index];
    const tv = rec[target];
    refPower += rv * rv;
    recPower += tv * tv;
    recMatchedPower += tv * tv;
    envDot += rv * tv;
    if (index > 0) {
      const rd = refDerivative[index];
      const td = recDerivative[target];
      refDerPower += rd * rd;
      recDerPower += td * td;
      derDot += rd * td;
    }
  }

  const envCosine = refPower > 1e-12 && recPower > 1e-12
    ? envDot / Math.sqrt(refPower * recPower)
    : 0;
  const onsetCosine = refDerPower > 1e-12 && recDerPower > 1e-12
    ? derDot / Math.sqrt(refDerPower * recDerPower)
    : 0;
  const gain = refPower > 1e-12 ? recMatchedPower / refPower : 0;

  const windowFrames = 60;
  const stepFrames = 30;
  let presentPower = 0;
  let goodPower = 0;
  let windows = 0;
  let tailFullPower = 0;
  let tailFullGood = true;
  for (let start = 0; start < ref.length; start += stepFrames) {
    const end = Math.min(ref.length, start + windowFrames);
    if (end - start < 12) break;
    let windowRefPower = 0;
    for (let index = start; index < end; index += 1) {
      windowRefPower += ref[index] * ref[index];
    }
    if (windowRefPower < refFeature.power * 0.008) continue;

    let localRefPower = 0;
    let localRecPower = 0;
    let localDot = 0;
    let localRefDerPower = 0;
    let localRecDerPower = 0;
    let localDerDot = 0;
    const localRefBands = [0, 0, 0, 0];
    const localRecBands = [0, 0, 0, 0];
    for (let index = start; index < end; index += 1) {
      const target = mappedIndex(index, lag, gaps, insertMode);
      if (target < 0 || target >= rec.length) continue;
      const rv = ref[index];
      const tv = rec[target];
      localRefPower += rv * rv;
      localRecPower += tv * tv;
      localDot += rv * tv;
      if (index > 0) {
        const rd = refDerivative[index];
        const td = recDerivative[target];
        localRefDerPower += rd * rd;
        localRecDerPower += td * td;
        localDerDot += rd * td;
      }
      for (let band = 0; band < 4; band += 1) {
        localRefBands[band] += refBands[band][index] ** 2;
        localRecBands[band] += recBands[band][target] ** 2;
      }
    }
    if (gain <= 1e-9 || localRecPower < windowRefPower * gain * 0.2) continue;
    windows += 1;
    presentPower += windowRefPower;
    const localEnv = localRefPower > 1e-12 && localRecPower > 1e-12
      ? localDot / Math.sqrt(localRefPower * localRecPower)
      : 0;
    const localOnset = localRefDerPower > 1e-12 && localRecDerPower > 1e-12
      ? localDerDot / Math.sqrt(localRefDerPower * localRecDerPower)
      : 0;
    const refBandTotal = localRefBands.reduce((sum, value) => sum + value, 0);
    const recBandTotal = localRecBands.reduce((sum, value) => sum + value, 0);
    let localSpectral = 0;
    if (refBandTotal > 1e-12 && recBandTotal > 1e-12) {
      localSpectral = bandOverlapSimilarity(
        localRefBands.map((value) => value / refBandTotal),
        localRecBands.map((value) => value / recBandTotal),
      );
    }
    const good = localEnv >= 0.5 && localOnset >= 0.3 && localSpectral >= 0.68;
    if (good) goodPower += windowRefPower;
    if (localRecPower >= windowRefPower * gain * 0.65) {
      tailFullPower = windowRefPower;
      tailFullGood = localEnv >= 0.5 && (
        good
        || localSpectral >= 0.82
      );
    }
  }

  return {
    envCosine,
    onsetCosine,
    temporalConsistency: presentPower > 0 ? goodPower / presentPower : 1,
    windows,
    insertMode,
    tailFullPower,
    tailFullGood,
  };
}

function measureContent(refFeature, recFeature, refBands, recBands, lag, gapRanges) {
  const refDerivative = positiveDerivative(refFeature.values);
  const recDerivative = positiveDerivative(recFeature.values);
  const replacement = evaluateMapping(
    refFeature,
    recFeature,
    refDerivative,
    recDerivative,
    refBands,
    recBands,
    lag,
    gapRanges,
    false,
  );
  if (gapRanges.length === 0) return replacement;

  const insertion = evaluateMapping(
    refFeature,
    recFeature,
    refDerivative,
    recDerivative,
    refBands,
    recBands,
    lag,
    gapRanges,
    true,
  );
  const replacementQuality = 0.65 * replacement.onsetCosine + 0.35 * replacement.envCosine;
  const insertionQuality = 0.65 * insertion.onsetCosine + 0.35 * insertion.envCosine;
  return insertionQuality > replacementQuality ? insertion : replacement;
}

function firstActiveFrame(frames, threshold) {
  for (let index = 0; index < frames.rms.length; index += 1) {
    if (frames.rms[index] >= threshold) return index;
  }
  return -1;
}

function lastActiveFrame(frames, threshold) {
  for (let index = frames.rms.length - 1; index >= 0; index -= 1) {
    if (frames.rms[index] >= threshold) return index;
  }
  return -1;
}

function detectTruncation(refFrames, refLevels, recFrames, recLevels, lag) {
  const refFirst = firstActiveFrame(refFrames, refLevels.threshold);
  const refLast = lastActiveFrame(refFrames, refLevels.threshold);
  const recFirst = firstActiveFrame(recFrames, recLevels.threshold);
  const recLast = lastActiveFrame(recFrames, recLevels.threshold);
  if (refFirst < 0 || refLast < 0 || recFirst < 0 || recLast < 0) {
    return { missingHeadMs: 0, missingTailMs: 0, truncatedHead: false, truncatedTail: false };
  }

  const activeSpan = refLast - refFirst + 1;
  const headFrames = Math.max(0, Math.min(activeSpan, (recFirst - lag) - refFirst));
  const tailFrames = Math.max(0, Math.min(activeSpan, refLast - (recLast - lag)));
  const headMs = headFrames * HOP * 1000 / SAMPLE_RATE;
  const tailMs = tailFrames * HOP * 1000 / SAMPLE_RATE;
  const missingHeadMs = headMs >= 15 ? round(headMs, 1) : 0;
  const missingTailMs = tailMs >= 15 ? round(tailMs, 1) : 0;
  return {
    missingHeadMs,
    missingTailMs,
    truncatedHead: missingHeadMs >= MIN_TRUNCATION_MS,
    truncatedTail: missingTailMs >= MIN_TRUNCATION_MS,
  };
}

function qualityMetrics(reference, received, offsetSamples) {
  const refStart = offsetSamples < 0 ? -offsetSamples : 0;
  const recStart = offsetSamples > 0 ? offsetSamples : 0;
  const length = Math.max(0, Math.min(
    reference.length - refStart,
    received.length - recStart,
  ));
  const refEnd = refStart + length;
  const recEnd = recStart + length;

  const referenceRms = rmsOf(reference, refStart, refEnd);
  const receivedRms = rmsOf(received, recStart, recEnd);
  const refPeak = peakOf(reference.subarray(refStart, refEnd));
  const recPeak = peakOf(received.subarray(recStart, recEnd));
  const refClipped = clippedCount(reference, refStart, refEnd);
  const recClipped = clippedCount(received, recStart, recEnd);
  const refFrames = buildFrames(reference.subarray(refStart, refEnd));
  const recFrames = buildFrames(received.subarray(recStart, recEnd));
  const refSorted = Array.from(refFrames.rms).sort((left, right) => left - right);
  const recSorted = Array.from(recFrames.rms).sort((left, right) => left - right);
  const refFloor = quantile(refSorted, 0.15);
  const recFloor = quantile(recSorted, 0.15);
  const refSpeech = quantile(refSorted, 0.85);
  const recSpeech = quantile(recSorted, 0.85);

  const referenceRmsDb = dbfs(referenceRms);
  const receivedRmsDb = dbfs(receivedRms);
  const referencePeakDb = dbfs(refPeak);
  const receivedPeakDb = dbfs(recPeak);
  const referenceNoiseFloorDb = dbfs(refFloor);
  const receivedNoiseFloorDb = dbfs(recFloor);
  const referenceSpeechLevelDb = dbfs(refSpeech);
  const receivedSpeechLevelDb = dbfs(recSpeech);
  const referenceSnrProxyDb = referenceNoiseFloorDb !== null && referenceSpeechLevelDb !== null
    ? referenceSpeechLevelDb - referenceNoiseFloorDb
    : null;
  const receivedSnrProxyDb = receivedNoiseFloorDb !== null && receivedSpeechLevelDb !== null
    ? receivedSpeechLevelDb - receivedNoiseFloorDb
    : null;

  return {
    alignedMs: round(length * 1000 / SAMPLE_RATE, 1),
    referenceRmsDb: round(referenceRmsDb, 2),
    receivedRmsDb: round(receivedRmsDb, 2),
    loudnessChangeDb: round(
      referenceRmsDb !== null && receivedRmsDb !== null
        ? receivedRmsDb - referenceRmsDb
        : null,
      2,
    ),
    referencePeakDb: round(referencePeakDb, 2),
    receivedPeakDb: round(receivedPeakDb, 2),
    peakChangeDb: round(
      referencePeakDb !== null && receivedPeakDb !== null
        ? receivedPeakDb - referencePeakDb
        : null,
      2,
    ),
    referenceClipped: refClipped,
    receivedClipped: recClipped,
    clippedFraction: length > 0 ? round(recClipped / length, 5) : 0,
    referenceNoiseFloorDb: round(referenceNoiseFloorDb, 2),
    receivedNoiseFloorDb: round(receivedNoiseFloorDb, 2),
    noiseAttenuationDb: round(
      referenceNoiseFloorDb !== null && receivedNoiseFloorDb !== null
        ? referenceNoiseFloorDb - receivedNoiseFloorDb
        : null,
      2,
    ),
    noiseFloorZeroed: recFloor <= 1e-9 && refFloor > 1e-9,
    referenceSpeechLevelDb: round(referenceSpeechLevelDb, 2),
    receivedSpeechLevelDb: round(receivedSpeechLevelDb, 2),
    speechLevelChangeDb: round(
      referenceSpeechLevelDb !== null && receivedSpeechLevelDb !== null
        ? receivedSpeechLevelDb - referenceSpeechLevelDb
        : null,
      2,
    ),
    referenceSnrProxyDb: round(referenceSnrProxyDb, 2),
    receivedSnrProxyDb: round(receivedSnrProxyDb, 2),
    snrProxyChangeDb: round(
      referenceSnrProxyDb !== null && receivedSnrProxyDb !== null
        ? receivedSnrProxyDb - referenceSnrProxyDb
        : null,
      2,
    ),
  };
}

export function compareQuality(reference, received, offsetMs = 0) {
  assertSamples(reference, 'reference');
  assertSamples(received, 'received');
  const offset = offsetMs == null ? 0 : offsetMs;
  if (!Number.isFinite(offset)) throw new TypeError('offsetMs 必须是有限数字或 null');
  return qualityMetrics(reference, received, Math.round(offset * SAMPLE_RATE / 1000));
}

function baseResult(reference, received, quality, reason) {
  const refRms = rmsOf(reference);
  const recRms = rmsOf(received);
  return {
    matched: false,
    score: 0,
    offsetMs: null,
    gaps: [],
    rmsDb: round(dbfs(recRms), 2),
    clipped: clippedCount(received),
    referenceRmsDb: round(dbfs(refRms), 2),
    referenceClipped: clippedCount(reference),
    peakDb: round(dbfs(peakOf(received)), 2),
    durationMs: round(received.length * 1000 / SAMPLE_RATE, 1),
    referenceDurationMs: round(reference.length * 1000 / SAMPLE_RATE, 1),
    correlation: 0,
    spectralSimilarity: null,
    onsetCorrelation: 0,
    temporalConsistency: 0,
    coverage: 0,
    ambiguous: false,
    duplicates: [],
    missingHeadMs: 0,
    missingTailMs: 0,
    truncatedHead: false,
    truncatedTail: false,
    quality,
    reason,
  };
}

export function compareAudio(reference, received) {
  assertSamples(reference, 'reference');
  assertSamples(received, 'received');

  const refFrames = buildFrames(reference);
  const recFrames = buildFrames(received);
  const refLevels = estimateLevels(refFrames);
  const recLevels = estimateLevels(recFrames);
  const refRms = rmsOf(reference);
  const recRms = rmsOf(received);

  if (refRms < SILENCE_RMS || peakOf(reference) < SILENCE_PEAK) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'reference_silence');
  }
  if (recRms < SILENCE_RMS || peakOf(received) < SILENCE_PEAK) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'received_silence');
  }
  if (reference.length < SAMPLE_RATE * 0.04 || received.length < SAMPLE_RATE * 0.02) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'too_short');
  }

  const refFeature = buildFeature(refFrames, refLevels);
  const recFeature = buildFeature(recFrames, recLevels);
  if (refFeature.power <= 1e-12 || recFeature.power <= 1e-12) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'insufficient_signal');
  }

  const minOverlap = Math.max(3, Math.floor(Math.min(
    refFeature.values.length, recFeature.values.length,
  ) * 0.25));
  const globalBest = searchBestLag(refFeature, recFeature, 0, refFeature.values.length, minOverlap);
  if (!globalBest) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'no_overlap');
  }

  let chosenLag = globalBest.lag;
  const firstActive = firstActiveFrame(refFrames, refLevels.threshold);
  if (firstActive >= 0) {
    const headEnd = Math.min(refFeature.values.length, firstActive + 160);
    const headOverlap = Math.max(2, Math.floor((headEnd - firstActive) * 0.2));
    const headBest = searchBestLag(refFeature, recFeature, firstActive, headEnd, headOverlap);
    if (headBest && headBest.cosine >= 0.68 && headBest.coverage >= 0.3) {
      const fullAtHead = correlationAt(
        refFeature.values,
        recFeature.values,
        headBest.lag,
        0,
        refFeature.values.length,
        refFeature.power,
        minOverlap,
      );
      if (fullAtHead && fullAtHead.coverage >= LIMITS.coverage) chosenLag = headBest.lag;
    }
  }

  let full = correlationAt(
    refFeature.values,
    recFeature.values,
    chosenLag,
    0,
    refFeature.values.length,
    refFeature.power,
    minOverlap,
  );
  if (!full) {
    return baseResult(reference, received, qualityMetrics(reference, received, 0), 'no_overlap');
  }

  let fineOffset = refineOffset(
    reference,
    received,
    chosenLag * HOP,
    refFeature,
    recFeature,
  );
  const refinedLag = Math.round(fineOffset / HOP);
  const refinedFull = correlationAt(
    refFeature.values,
    recFeature.values,
    refinedLag,
    0,
    refFeature.values.length,
    refFeature.power,
    minOverlap,
  );
  if (refinedFull && refinedFull.quality >= full.quality - 0.02) {
    chosenLag = refinedLag;
    full = refinedFull;
  } else {
    fineOffset = chosenLag * HOP;
  }

  const gapRanges = findGapRanges(recFrames, recLevels, refFrames, refLevels, chosenLag);
  const truncation = detectTruncation(refFrames, refLevels, recFrames, recLevels, chosenLag);
  const refBands = buildBandRms(reference);
  const recBands = buildBandRms(received);
  const content = measureContent(
    refFeature,
    recFeature,
    refBands,
    recBands,
    chosenLag,
    gapRanges,
  );
  const spectralAfterRefine = measureSpectralSimilarity(
    refFrames,
    recFrames,
    refBands,
    recBands,
    chosenLag,
    refLevels,
    recLevels,
    gapRanges,
    content.insertMode,
  );
  const coverage = full.coverage;
  const correlation = full.cosine;
  const spectralSimilarity = spectralAfterRefine.similarity ?? 0;
  const score = clamp01(correlation * spectralSimilarity * (0.7 + 0.3 * coverage));
  const matched = correlation >= LIMITS.correlation
    && coverage >= LIMITS.coverage
    && spectralAfterRefine.compared > 0
    && spectralSimilarity >= LIMITS.spectralSimilarity
    && content.onsetCosine >= LIMITS.onsetCorrelation
    && content.temporalConsistency >= LIMITS.temporalConsistency
    && (truncation.truncatedTail
      || content.tailFullPower < refFeature.power * 0.01
      || content.tailFullGood)
    && score >= LIMITS.score;

  const quality = qualityMetrics(reference, received, fineOffset);
  if (!matched) {
    return {
      ...baseResult(reference, received, quality, 'source_mismatch'),
      score: round(score, 4),
      correlation: round(correlation, 4),
      spectralSimilarity: round(spectralSimilarity, 4),
      onsetCorrelation: round(content.onsetCosine, 4),
      temporalConsistency: round(content.temporalConsistency, 4),
      coverage: round(coverage, 4),
    };
  }

  const duplicates = findDuplicates(
    refFeature,
    recFeature,
    chosenLag,
    minOverlap,
    correlation,
  );
  return {
    matched: true,
    score: round(score, 4),
    offsetMs: round(fineOffset * 1000 / SAMPLE_RATE, 1),
    gaps: formatGaps(gapRanges),
    rmsDb: round(dbfs(recRms), 2),
    clipped: clippedCount(received),
    referenceRmsDb: round(dbfs(refRms), 2),
    referenceClipped: clippedCount(reference),
    peakDb: round(dbfs(peakOf(received)), 2),
    durationMs: round(received.length * 1000 / SAMPLE_RATE, 1),
    referenceDurationMs: round(reference.length * 1000 / SAMPLE_RATE, 1),
    correlation: round(correlation, 4),
    spectralSimilarity: round(spectralSimilarity, 4),
    onsetCorrelation: round(content.onsetCosine, 4),
    temporalConsistency: round(content.temporalConsistency, 4),
    coverage: round(coverage, 4),
    ambiguous: duplicates.length > 0,
    duplicates,
    ...truncation,
    quality,
    reason: null,
  };
}
