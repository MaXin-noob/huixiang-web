import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  decodeInt16Pcm,
  encodeInt16Pcm,
  encodePcm16Wav,
  readWavFile,
  WAV_FORMAT,
} from './wav.mjs';

const SAPI_SCRIPT = fileURLToPath(new URL('./sapi-synth.ps1', import.meta.url));
const MIN_SAMPLES = WAV_FORMAT.sampleRate;
const MAX_SAMPLES = WAV_FORMAT.sampleRate * 5;

export const SAMPLE_NAMES = Object.freeze([
  'A1.wav',
  'A2.wav',
  'A3.wav',
  'B1.wav',
  'B2.wav',
  'B3.wav',
  'clean.wav',
  'soft.wav',
  'loud.wav',
  'fan.wav',
  'keys.wav',
  'fan-mix.wav',
  'keys-mix.wav',
]);

const VOICE_JOBS = Object.freeze([
  { name: 'A1', voiceRole: 'A', text: '苹果一号，测试开始。' },
  { name: 'A2', voiceRole: 'A', text: '苹果二号，测试继续。' },
  { name: 'A3', voiceRole: 'A', text: '苹果三号，测试结束。' },
  { name: 'B1', voiceRole: 'B', text: '橙子四号，测试开始。' },
  { name: 'B2', voiceRole: 'B', text: '橙子五号，测试继续。' },
  { name: 'B3', voiceRole: 'B', text: '橙子六号，测试结束。' },
  { name: 'clean', voiceRole: 'clean', text: '一二三四五六七八九，首尾清晰。' },
]);

const NOISE_SEEDS = Object.freeze({
  fan: 0x51a7c0de,
  keys: 0x2d91e4b3,
});

function clampSample(value) {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return Math.round(value);
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export function generateNoiseSamples(kind, sampleCount, seed) {
  if (!Number.isInteger(sampleCount) || sampleCount <= 0) {
    throw new Error('噪声样本数必须为正整数');
  }
  if (kind !== 'fan' && kind !== 'keys') {
    throw new Error('不支持的确定性噪声类型');
  }

  const samples = new Int16Array(sampleCount);
  const random = seededRandom(seed);

  if (kind === 'fan') {
    let low = 0;
    let lower = 0;
    for (let index = 0; index < sampleCount; index += 1) {
      const white = random() * 2 - 1;
      low += 0.035 * (white - low);
      lower += 0.006 * (low - lower);
      const seconds = index / WAV_FORMAT.sampleRate;
      const hum = 0.22 * Math.sin(2 * Math.PI * 120 * seconds)
        + 0.08 * Math.sin(2 * Math.PI * 240 * seconds);
      const amplitude = 0.18 * (low * 2.4 + lower * 2 + hum * 0.35 + white * 0.03);
      samples[index] = clampSample(amplitude * 32767);
    }
    return samples;
  }

  let click = null;
  let nextClickSeconds = 0.12;
  for (let index = 0; index < sampleCount; index += 1) {
    const seconds = index / WAV_FORMAT.sampleRate;
    if (!click && seconds >= nextClickSeconds) {
      click = {
        start: index,
        length: Math.round((0.012 + random() * 0.025) * WAV_FORMAT.sampleRate),
        amplitude: 0.22 + random() * 0.28,
        frequency: 750 + random() * 1800,
      };
      nextClickSeconds = seconds + 0.17 + random() * 0.34;
    }

    let value = 0.0035 * (random() * 2 - 1)
      + 0.002 * Math.sin(2 * Math.PI * 50 * seconds);
    if (click) {
      const position = index - click.start;
      if (position >= click.length) {
        click = null;
      } else {
        const decay = Math.exp(-position / (click.length * 0.28));
        const phase = (2 * Math.PI * click.frequency * position) / WAV_FORMAT.sampleRate;
        value += click.amplitude * decay * (0.65 * Math.sin(phase) + 0.35 * (random() * 2 - 1));
      }
    }
    samples[index] = clampSample(value * 32767);
  }
  return samples;
}

export function scalePcm16(samples, gain) {
  const output = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    output[index] = clampSample(samples[index] * gain);
  }
  return output;
}

export function normalizePeak(samples, targetPeak) {
  let peak = 0;
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample));
  }
  if (peak === 0) throw new Error('语音数据全为静音');
  return scalePcm16(samples, (targetPeak * 32767) / peak);
}

export function mixPcm16(voice, noise, voiceGain, noiseGain) {
  if (noise.length < voice.length) {
    throw new Error('混合噪声短于人声');
  }
  const output = new Int16Array(voice.length);
  for (let index = 0; index < voice.length; index += 1) {
    output[index] = clampSample(voice[index] * voiceGain + noise[index] * noiseGain);
  }
  return output;
}

function trimPadAndBound(samples) {
  let first = -1;
  let last = -1;
  for (let index = 0; index < samples.length; index += 1) {
    if (Math.abs(samples[index]) > 96) {
      if (first < 0) first = index;
      last = index;
    }
  }
  if (first < 0) throw new Error('本地 SAPI 输出为静音');

  const leadingPad = Math.round(WAV_FORMAT.sampleRate * 0.08);
  const trailingPad = Math.round(WAV_FORMAT.sampleRate * 0.22);
  const start = Math.max(0, first - leadingPad);
  const end = Math.min(samples.length, last + 1 + trailingPad);
  let trimmed = samples.slice(start, end);

  if (trimmed.length < MIN_SAMPLES) {
    const padded = new Int16Array(MIN_SAMPLES);
    padded.set(trimmed);
    trimmed = padded;
  }
  if (trimmed.length > MAX_SAMPLES) {
    throw new Error(`短句时长 ${(trimmed.length / WAV_FORMAT.sampleRate).toFixed(2)} 秒超过 5 秒`);
  }
  return trimmed;
}

function pitchResample(samples, pitchFactor) {
  if (pitchFactor === 1) return samples;
  const outputLength = Math.floor(samples.length / pitchFactor);
  const output = new Int16Array(outputLength);
  for (let index = 0; index < outputLength; index += 1) {
    const source = index * pitchFactor;
    const left = Math.floor(source);
    const right = Math.min(samples.length - 1, left + 1);
    const fraction = source - left;
    output[index] = clampSample(samples[left] * (1 - fraction) + samples[right] * fraction);
  }
  return output;
}

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function parseJsonOutput(stdout, stderr, code) {
  const text = stdout.trim();
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      const line = text.split(/\r?\n/).reverse().find((item) => item.trim().startsWith('{'));
      if (line) {
        try {
          return JSON.parse(line);
        } catch {
          // 下方统一报告。
        }
      }
    }
  }
  throw new Error(stderr.trim() || `SAPI 辅助脚本失败，退出码 ${code}`);
}

function runSapi(action, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershellPath(),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        SAPI_SCRIPT,
        '-Action',
        action,
        ...extraArgs,
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        const payload = parseJsonOutput(stdout, stderr, code);
        if (code !== 0 || !payload.ok) {
          reject(new Error(payload.error || '本地 SAPI 调用失败'));
          return;
        }
        resolve(payload);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function findExistingOutputs(outputDir) {
  const existing = [];
  for (const name of SAMPLE_NAMES) {
    try {
      await access(path.join(outputDir, name), fsConstants.F_OK);
      existing.push(name);
    } catch {
      // 文件不存在，可继续。
    }
  }
  return existing;
}

async function readRawPcm(file) {
  const wav = await readWavFile(file);
  return decodeInt16Pcm(wav.buffer, wav.dataOffset, wav.dataSize);
}

async function writePcmWav(file, samples) {
  await writeFile(file, encodePcm16Wav(encodeInt16Pcm(samples)), { flag: 'wx' });
}

export async function prepareSamples(outputDir, { log = () => {} } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('样本准备命令仅支持 Windows 本地 SAPI');
  }
  if (typeof outputDir !== 'string' || outputDir.trim() === '') {
    throw new Error('必须通过 --output 指定样本目录');
  }

  const resolvedOutput = path.resolve(outputDir);
  await mkdir(resolvedOutput, { recursive: true });
  const existing = await findExistingOutputs(resolvedOutput);
  if (existing.length > 0) {
    throw new Error(`拒绝覆盖已有样本：${existing.join('、')}`);
  }

  const voicePayload = await runSapi('list');
  const voices = Array.isArray(voicePayload.voices) ? voicePayload.voices : [];
  const chineseVoices = voices
    .filter((voice) => /^zh(?:-|$)/i.test(String(voice.culture || '')))
    .sort((left, right) => Number(!/^zh-CN$/i.test(left.culture)) - Number(!/^zh-CN$/i.test(right.culture)));
  if (chineseVoices.length === 0) {
    throw new Error('未找到已安装的本地中文 SAPI 语音；本命令不会下载或安装语音');
  }

  const voiceA = chineseVoices[0];
  const voiceB = chineseVoices[1] || chineseVoices[0];
  const distinctVoice = voiceA.index !== voiceB.index;

  const staging = await mkdtemp(path.join(resolvedOutput, '.voice-samples-'));
  const rawDir = path.join(staging, 'raw');
  const outDir = path.join(staging, 'out');

  try {
    await mkdir(rawDir);
    await mkdir(outDir);
    const jobs = VOICE_JOBS.map((job) => ({
      ...job,
      voiceIndex: job.voiceRole === 'B' ? voiceB.index : voiceA.index,
      rate: ({A1:0,A2:-1,A3:2,B1:1,B2:0,B3:-1})[job.name] ?? 0,
      volume: 100,
      output: path.join(rawDir, `${job.name}.wav`),
    }));
    const jobFile = path.join(staging, 'jobs.json');
    await writeFile(jobFile, JSON.stringify(jobs), { encoding: 'utf8', flag: 'wx' });
    await runSapi('synth', ['-JobFile', jobFile]);

    const rawSamples = {};
    for (const job of jobs) {
      rawSamples[job.name] = await readRawPcm(job.output);
    }

    const fittedSpeech = (samples, peak, pitchFactor = 1) => {
      let output = trimPadAndBound(samples);
      output = pitchResample(output, pitchFactor);
      if (output.length < MIN_SAMPLES || output.length > MAX_SAMPLES) {
        throw new Error(`处理后语音时长 ${(output.length / WAV_FORMAT.sampleRate).toFixed(2)} 秒超出 1～5 秒`);
      }
      return normalizePeak(output, peak);
    };

    const outputs = {};
    for (const name of ['A1', 'A2', 'A3']) {
      outputs[name] = fittedSpeech(rawSamples[name], 0.75);
    }
    const bPitchFactor = distinctVoice ? 1 : 0.9;
    for (const name of ['B1', 'B2', 'B3']) {
      outputs[name] = fittedSpeech(rawSamples[name], 0.75, bPitchFactor);
    }

    const clean = fittedSpeech(rawSamples.clean, 0.72);
    outputs.clean = clean;
    outputs.soft = scalePcm16(clean, 0.45);
    outputs.loud = normalizePeak(clean, 0.94);

    const noiseSamples = 3 * WAV_FORMAT.sampleRate;
    outputs.fan = generateNoiseSamples('fan', noiseSamples, NOISE_SEEDS.fan);
    outputs.keys = generateNoiseSamples('keys', noiseSamples, NOISE_SEEDS.keys);
    const fanMixNoise = generateNoiseSamples('fan', clean.length, NOISE_SEEDS.fan);
    const keysMixNoise = generateNoiseSamples('keys', clean.length, NOISE_SEEDS.keys);
    outputs['fan-mix'] = mixPcm16(clean, fanMixNoise, 0.85, 0.8);
    outputs['keys-mix'] = mixPcm16(clean, keysMixNoise, 0.85, 0.55);

    for (const name of SAMPLE_NAMES) {
      const key = name.replace(/\.wav$/i, '');
      await writePcmWav(path.join(outDir, name), outputs[key]);
    }

    const raceExisting = await findExistingOutputs(resolvedOutput);
    if (raceExisting.length > 0) {
      throw new Error(`拒绝覆盖已有样本：${raceExisting.join('、')}`);
    }

    const published = [];
    try {
      for (const name of SAMPLE_NAMES) {
        const destination = path.join(resolvedOutput, name);
        await copyFile(path.join(outDir, name), destination, fsConstants.COPYFILE_EXCL);
        published.push(destination);
      }
    } catch (error) {
      for (const file of published) {
        await rm(file, { force: true });
      }
      throw error;
    }

    log(`已生成 ${SAMPLE_NAMES.length} 个样本：${resolvedOutput}`);
    return { outputDir: resolvedOutput, files: published };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function usage() {
  return [
    '用法：node tools/voice-e2e/windows/prepare-samples.mjs --output <样本目录>',
    '',
    '使用 Windows 已安装的本地中文 SAPI 语音生成单声道 48 kHz PCM16 样本。',
    '不会下载或安装语音，也不会覆盖目录中已有的同名样本。',
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      output: { type: 'string', short: 'o' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });
  if (values.help) {
    console.log(usage());
    return;
  }
  if (!values.output) {
    throw new Error(usage());
  }
  await prepareSamples(values.output, { log: (message) => console.log(message) });
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const currentPath = fileURLToPath(import.meta.url);
const isMain = process.platform === 'win32'
  ? entryPath.toLowerCase() === currentPath.toLowerCase()
  : entryPath === currentPath;

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
