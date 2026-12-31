import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SAMPLE_RATE,
  readWav,
  writeWav,
  compareAudio,
  compareQuality,
} from '../../tools/voice-e2e/analysis/index.mjs';

const MS = SAMPLE_RATE / 1000;

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0x100000000) * 2 - 1;
  };
}

function fillBurst(target, start, params) {
  const length = Math.max(2, Math.round(params.ms * MS));
  const raw = new Float64Array(length);
  const random = makeRng(params.seed);
  const modulationRandom = makeRng(params.seed ^ 0x9e3779b9);
  const fastAlpha = 0.04 + params.brightness * 0.55;
  const seed = params.seed >>> 0;
  const attackRatio = 0.1 + ((seed >>> 4) % 6) * 0.08;
  const modulationCycles = 1 + ((seed >>> 8) % 3);
  const modulationDepth = 0.22 + ((seed >>> 11) % 4) * 0.1;
  let slow = 0;
  let fast = 0;
  let modulationState = 0;
  let peak = 0;

  for (let index = 0; index < length; index += 1) {
    const white = random();
    slow += (white - slow) * 0.025;
    fast += (white - fast) * fastAlpha;
    const modulationNoise = modulationRandom();
    modulationState += (modulationNoise - modulationState) * 0.035;
    const band = (fast - slow * 0.65) * (0.55 + 0.7 * Math.abs(modulationState));
    raw[index] = band;
    peak = Math.max(peak, Math.abs(band));
  }

  const normalizer = peak || 1;
  const targetPeak = Math.min(0.9, params.amp * 2);
  const fade = Math.max(8, Math.round(length * 0.08));
  for (let index = 0; index < length; index += 1) {
    const phase = index / (length - 1);
    const edge = Math.min(1, index / fade, (length - 1 - index) / fade);
    const asymmetric = phase < attackRatio
      ? Math.sin(Math.PI * 0.5 * phase / attackRatio)
      : Math.sin(Math.PI * 0.5 * (1 - phase) / (1 - attackRatio));
    const modulation = 1 - modulationDepth
      * (0.5 - 0.5 * Math.cos(2 * Math.PI * modulationCycles * phase)) ** 2;
    const shape = (asymmetric ** 0.75) * modulation * edge;
    target[start + index] = targetPeak * (raw[index] / normalizer) * shape;
  }
  return length;
}

function makeFixture(segments) {
  let totalMs = 0;
  for (const segment of segments) totalMs += segment.ms + (segment.gapMs ?? 0);
  const samples = new Float32Array(Math.round(totalMs * MS));
  let cursor = 0;
  const positions = [];
  for (const segment of segments) {
    const start = cursor;
    const length = fillBurst(samples, start, segment);
    positions.push({ startMs: start / MS, endMs: (start + length) / MS, ...segment });
    cursor += length + Math.round((segment.gapMs ?? 0) * MS);
  }
  return { samples, positions, durationMs: totalMs };
}

const REFERENCE_SEGMENTS = [
  { ms: 170, gapMs: 45, amp: 0.34, brightness: 0.14, seed: 1101 },
  { ms: 210, gapMs: 50, amp: 0.26, brightness: 0.24, seed: 1102 },
  { ms: 150, gapMs: 380, amp: 0.32, brightness: 0.11, seed: 1103 },
  { ms: 190, gapMs: 40, amp: 0.28, brightness: 0.2, seed: 1104 },
  { ms: 240, gapMs: 50, amp: 0.36, brightness: 0.15, seed: 1105 },
  { ms: 180, gapMs: 50, amp: 0.22, brightness: 0.3, seed: 1106 },
  { ms: 230, gapMs: 45, amp: 0.31, brightness: 0.18, seed: 1107 },
  { ms: 170, gapMs: 0, amp: 0.27, brightness: 0.22, seed: 1108 },
];

function codecLike(samples, gain = 0.32) {
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const previous = samples[Math.max(0, index - 1)];
    const current = samples[index];
    const next = samples[Math.min(samples.length - 1, index + 1)];
    const filtered = (previous + 2 * current + next) / 4;
    const quantized = Math.round(filtered * 4096) / 4096;
    output[index] = quantized * gain;
  }
  return output;
}

function addNoise(samples, rms, seed = 9001) {
  const random = makeRng(seed);
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    output[index] = samples[index] + random() * rms * Math.sqrt(3);
  }
  return output;
}

function withDelayAndTail(samples, delayMs, tailMs = 80, noiseRms = 0.004, seed = 42) {
  const delay = Math.round(delayMs * MS);
  const tail = Math.round(tailMs * MS);
  const output = new Float32Array(delay + samples.length + tail);
  const random = makeRng(seed);
  const noiseScale = noiseRms * Math.sqrt(3);
  for (let index = 0; index < output.length; index += 1) {
    const sourceIndex = index - delay;
    const signal = sourceIndex >= 0 && sourceIndex < samples.length ? samples[sourceIndex] : 0;
    output[index] = signal + random() * noiseScale;
  }
  return { samples: output, delayMs };
}

function zeroRange(samples, startMs, endMs) {
  const output = samples.slice();
  const start = Math.max(0, Math.round(startMs * MS));
  const end = Math.min(output.length, Math.round(endMs * MS));
  output.fill(0, start, end);
  return output;
}

test('WAV 同步读写 48 kHz 单声道 PCM16 并拒绝错误格式', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'huixiang-analysis-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'roundtrip.wav');
  const input = Float32Array.from([-1, -0.5, 0, 0.25, 1]);
  writeWav(file, input);

  const header = fs.readFileSync(file);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF');
  assert.equal(header.toString('ascii', 8, 12), 'WAVE');
  assert.equal(header.readUInt16LE(20), 1);
  assert.equal(header.readUInt16LE(22), 1);
  assert.equal(header.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(header.readUInt32LE(28), 96000);
  assert.equal(header.readUInt16LE(34), 16);

  const output = readWav(file);
  assert.ok(output instanceof Float32Array);
  assert.equal(output.length, input.length);
  for (let index = 0; index < input.length; index += 1) {
    assert.ok(Math.abs(output[index] - input[index]) <= 4e-5);
  }

  assert.throws(() => writeWav('relative.wav', input), /绝对路径/);
  assert.throws(() => readWav('relative.wav'), /绝对路径/);

  const invalid = header.slice();
  invalid.writeUInt32LE(44100, 24);
  const badFile = path.join(directory, 'bad-rate.wav');
  fs.writeFileSync(badFile, invalid);
  assert.throws(() => readWav(badFile), /48 kHz/);
});

test('带延迟、衰减噪声和近似编解码处理的信号可匹配并忽略自然停顿', () => {
  const fixture = makeFixture(REFERENCE_SEGMENTS);
  const degraded = addNoise(codecLike(fixture.samples), 0.003, 7001);
  const delayed = withDelayAndTail(degraded, 137, 90, 0.003, 7002);
  const result = compareAudio(fixture.samples, delayed.samples);

  assert.equal(result.matched, true, JSON.stringify(result));
  assert.ok(Math.abs(result.offsetMs - 137) <= 12, `offset=${result.offsetMs}`);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.ambiguous, false);
  assert.equal(result.missingHeadMs, 0);
  assert.equal(result.missingTailMs, 0);
  assert.equal(result.clipped, 0);
  assert.equal(result.referenceClipped, 0);
  assert.ok(result.rmsDb < 0 && Number.isFinite(result.rmsDb));
  assert.ok(result.score >= 0.33, `score=${result.score}`);
});

test('替换或插入 100 ms 缺口均能定位，且不误报自然停顿', () => {
  const fixture = makeFixture(REFERENCE_SEGMENTS);
  const active = fixture.positions[4];
  const gapStart = active.startMs + 55;
  const gapEnd = gapStart + 100;

  const replaced = zeroRange(fixture.samples, gapStart, gapEnd);
  const receivedReplaced = withDelayAndTail(
    addNoise(codecLike(replaced), 0.003, 7101),
    120,
    60,
    0.003,
    7102,
  ).samples;
  const replacedResult = compareAudio(fixture.samples, receivedReplaced);
  assert.equal(replacedResult.matched, true, JSON.stringify(replacedResult));
  assert.equal(replacedResult.gaps.length, 1, JSON.stringify(replacedResult.gaps));
  const expectedStart = 120 + gapStart;
  assert.ok(
    Math.abs(replacedResult.gaps[0].startMs - expectedStart) <= 20,
    `gap=${JSON.stringify(replacedResult.gaps[0])}, expected=${expectedStart}`,
  );
  assert.ok(Math.abs(replacedResult.gaps[0].endMs - replacedResult.gaps[0].startMs - 100) <= 20);

  const insertAt = Math.round(gapStart * MS);
  const inserted = new Float32Array(
    fixture.samples.length + Math.round(100 * MS),
  );
  inserted.set(fixture.samples.subarray(0, insertAt), 0);
  inserted.set(fixture.samples.subarray(insertAt), insertAt + Math.round(100 * MS));
  const receivedInserted = withDelayAndTail(
    addNoise(codecLike(inserted), 0.003, 7103),
    85,
    50,
    0.003,
    7104,
  ).samples;
  const insertedResult = compareAudio(fixture.samples, receivedInserted);
  assert.equal(insertedResult.matched, true, JSON.stringify(insertedResult));
  assert.equal(insertedResult.gaps.length, 1, JSON.stringify(insertedResult.gaps));
  assert.ok(Math.abs(insertedResult.gaps[0].startMs - (85 + gapStart)) <= 20);
});

test('已知首尾裁剪会报告缺失区间，幅度削波同时计数', () => {
  const fixture = makeFixture(REFERENCE_SEGMENTS);
  const headMs = 130;
  const tailMs = 150;
  const trimmed = fixture.samples.slice(
    Math.round(headMs * MS),
    fixture.samples.length - Math.round(tailMs * MS),
  );
  const received = withDelayAndTail(codecLike(trimmed), 70, 60, 0.002, 7201).samples;
  const result = compareAudio(fixture.samples, received);

  assert.equal(result.matched, true, JSON.stringify(result));
  assert.ok(result.offsetMs < 0, `offset=${result.offsetMs}`);
  assert.ok(Math.abs(result.offsetMs - (70 - headMs)) <= 15, `offset=${result.offsetMs}`);
  assert.equal(result.truncatedHead, true, JSON.stringify(result));
  assert.equal(result.truncatedTail, true, JSON.stringify(result));
  assert.ok(Math.abs(result.missingHeadMs - headMs) <= 35, `head=${result.missingHeadMs}`);
  assert.ok(Math.abs(result.missingTailMs - tailMs) <= 35, `tail=${result.missingTailMs}`);

  const saturated = new Float32Array(fixture.samples.length);
  for (let index = 0; index < fixture.samples.length; index += 1) {
    saturated[index] = Math.max(-1, Math.min(1, fixture.samples[index] * 8));
  }
  const clippedResult = compareAudio(fixture.samples, saturated);
  assert.equal(clippedResult.matched, true, JSON.stringify(clippedResult));
  assert.ok(clippedResult.clipped > 0);
  assert.ok(clippedResult.quality.receivedClipped >= clippedResult.clipped);
});

test('错源、相似开头不同尾音与静音均被拒绝', () => {
  const reference = makeFixture(REFERENCE_SEGMENTS);

  const wrongFixture = makeFixture([
    { ms: 320, gapMs: 90, amp: 0.3, brightness: 0.55, seed: 5001 },
    { ms: 120, gapMs: 500, amp: 0.24, brightness: 0.4, seed: 5002 },
    { ms: 280, gapMs: 70, amp: 0.34, brightness: 0.6, seed: 5003 },
    { ms: 360, gapMs: 120, amp: 0.26, brightness: 0.45, seed: 5004 },
    { ms: 150, gapMs: 0, amp: 0.3, brightness: 0.58, seed: 5005 },
  ]);
  const wrong = withDelayAndTail(codecLike(wrongFixture.samples), 160, 50, 0.002, 7301).samples;
  const wrongResult = compareAudio(reference.samples, wrong);
  assert.equal(wrongResult.matched, false);
  assert.equal(wrongResult.offsetMs, null);
  assert.equal(wrongResult.reason, 'source_mismatch');

  const similarTail = makeFixture([
    REFERENCE_SEGMENTS[0],
    REFERENCE_SEGMENTS[1],
    REFERENCE_SEGMENTS[2],
    REFERENCE_SEGMENTS[3],
    { ms: 330, gapMs: 35, amp: 0.33, brightness: 0.52, seed: 6205 },
    { ms: 110, gapMs: 130, amp: 0.2, brightness: 0.42, seed: 6206 },
    { ms: 310, gapMs: 55, amp: 0.31, brightness: 0.58, seed: 6207 },
    { ms: 150, gapMs: 0, amp: 0.25, brightness: 0.48, seed: 6208 },
  ]);
  const similarReceived = withDelayAndTail(
    codecLike(similarTail.samples),
    95,
    60,
    0.002,
    7302,
  ).samples;
  const similarResult = compareAudio(reference.samples, similarReceived);
  assert.equal(similarResult.matched, false, JSON.stringify(similarResult));
  assert.equal(similarResult.offsetMs, null);

  const spectralTail = makeFixture(REFERENCE_SEGMENTS.map((segment, index) => (
    index >= 5 ? { ...segment, seed: segment.seed + 500, brightness: 1 } : segment
  )));
  const spectralTailResult = compareAudio(
    reference.samples,
    withDelayAndTail(codecLike(spectralTail.samples), 95, 60, 0.002, 7303).samples,
  );
  assert.equal(spectralTailResult.matched, false, JSON.stringify(spectralTailResult));
  assert.equal(spectralTailResult.offsetMs, null);

  const zeros = new Float32Array(Math.round(900 * MS));
  assert.equal(compareAudio(zeros, reference.samples).matched, false);
  assert.equal(compareAudio(reference.samples, zeros).matched, false);
  assert.equal(compareAudio(reference.samples, zeros).rmsDb, null);
  assert.equal(compareAudio(reference.samples, zeros).offsetMs, null);

  const random = makeRng(7350);
  const stationaryNoise = new Float32Array(SAMPLE_RATE);
  for (let index = 0; index < stationaryNoise.length; index += 1) {
    stationaryNoise[index] = random() * 0.05;
  }
  assert.equal(compareAudio(reference.samples, stationaryNoise).matched, false);
});

test('重复整段会标记歧义并列出备选偏移', () => {
  const fixture = makeFixture(REFERENCE_SEGMENTS);
  const degraded = codecLike(fixture.samples);
  const spacing = Math.round(260 * MS);
  const repeated = new Float32Array(degraded.length * 2 + spacing);
  repeated.set(degraded, 0);
  repeated.set(degraded, degraded.length + spacing);
  const received = withDelayAndTail(repeated, 115, 70, 0.002, 7401).samples;
  const result = compareAudio(fixture.samples, received);

  assert.equal(result.matched, true, JSON.stringify(result));
  assert.equal(result.ambiguous, true);
  assert.ok(result.duplicates.length >= 1);
  assert.ok(Math.abs(result.offsetMs - 115) <= 15, `offset=${result.offsetMs}`);
  const expectedSecond = 115 + fixture.durationMs + 260;
  assert.ok(
    result.duplicates.some((item) => Math.abs(item.offsetMs - expectedSecond) <= 30),
    `duplicates=${JSON.stringify(result.duplicates)}, expected=${expectedSecond}`,
  );
});

test('音质对比量化响度变化和低能量本底衰减', () => {
  const random = makeRng(8801);
  const noise = new Float32Array(SAMPLE_RATE);
  for (let index = 0; index < noise.length; index += 1) {
    noise[index] = random() * 0.03;
  }
  const attenuated = new Float32Array(noise.length);
  for (let index = 0; index < noise.length; index += 1) {
    attenuated[index] = noise[index] * 0.5;
  }
  const quality = compareQuality(noise, attenuated);

  assert.ok(Math.abs(quality.loudnessChangeDb + 6.02) <= 0.15, JSON.stringify(quality));
  assert.ok(Math.abs(quality.noiseAttenuationDb - 6.02) <= 0.2, JSON.stringify(quality));
  assert.ok(Math.abs(quality.speechLevelChangeDb + 6.02) <= 0.2, JSON.stringify(quality));
  assert.equal(quality.clippedFraction, 0);
  assert.equal(quality.referenceClipped, 0);
  assert.equal(quality.receivedClipped, 0);
});
