#!/usr/bin/env node
// 可复现构建：从锁定的 RNNoise 源码 + 校验过的模型编译原生对照与 WASM，并验证 W01/W02 阈值。
//
// 用法：
//   node tools/rnnoise/build.mjs --zig <zig 可执行文件> --model-tar <rnnoise_data-<hash>.tar.gz>
//   node tools/rnnoise/build.mjs --zig <zig> --model-dir <已解压目录，含 src/rnnoise_data.c>
// 可选：--out <wasm 输出路径>  --build-dir <临时构建目录>

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bufferToFloat32, float32ToBuffer, makeSample, SAMPLE_RATE } from './sample.mjs';
import { compareWaveforms, createStream, instantiateRnnoise, runFresh } from './parity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const manifest = JSON.parse(readFileSync(path.join(here, 'manifest.json'), 'utf8'));

function fail(message) {
  console.error(`build failed: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {
    zig: process.env.ZIG || 'zig',
    modelTar: '',
    modelDir: process.env.RNNOISE_MODEL_DIR || '',
    out: path.join(repoRoot, 'src', 'audio', 'rnnoise', manifest.wasmFile),
    buildDir: path.join(repoRoot, '.tmp', 'rnnoise-build-repro'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value) fail(`missing value for ${arg}`);
      return value;
    };
    if (arg === '--zig') opts.zig = next();
    else if (arg === '--model-tar') opts.modelTar = next();
    else if (arg === '--model-dir') opts.modelDir = next();
    else if (arg === '--out') opts.out = path.resolve(next());
    else if (arg === '--build-dir') opts.buildDir = path.resolve(next());
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: node tools/rnnoise/build.mjs --zig <zig> (--model-tar <tar.gz> | --model-dir <dir>) [--out <wasm>] [--build-dir <dir>]',
      );
      process.exit(0);
    } else {
      fail(`unknown argument ${arg}`);
    }
  }
  return opts;
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function runZig(zig, args, env, label) {
  const result = spawnSync(zig, args, { stdio: 'inherit', env });
  if (result.error) fail(`${label}: ${result.error.message}`);
  if (result.status !== 0) fail(`${label} exited with ${result.status}`);
}

const opts = parseArgs(process.argv.slice(2));
mkdirSync(opts.buildDir, { recursive: true });
for (const dir of ['tmp', 'zig-cache-local', 'zig-cache-global']) {
  mkdirSync(path.join(opts.buildDir, dir), { recursive: true });
}

// 1. 固定工具链
const versionResult = spawnSync(opts.zig, ['version'], { encoding: 'utf8' });
if (versionResult.error) fail(`cannot run zig: ${versionResult.error.message}`);
const zigVersion = `zig ${versionResult.stdout.trim()}`;
if (zigVersion !== manifest.toolchain) {
  fail(`toolchain mismatch: expected ${manifest.toolchain}, got ${zigVersion}`);
}
console.log(`[1/5] toolchain ${zigVersion}`);

// 2. 锁定源码与模型
const upstreamDir = path.join(here, 'upstream');
const upstreamSrc = path.join(upstreamDir, 'src');
const upstreamInc = path.join(upstreamDir, 'include');
const modelVersion = readFileSync(path.join(upstreamDir, 'model_version'), 'utf8').trim();
if (modelVersion !== manifest.modelVersion) {
  fail(`upstream/model_version mismatch: ${modelVersion}`);
}
const sourceNames = [
  'denoise.c',
  'rnn.c',
  'pitch.c',
  'kiss_fft.c',
  'celt_lpc.c',
  'nnet.c',
  'nnet_default.c',
  'parse_lpcnet_weights.c',
  'rnnoise_tables.c',
];
for (const name of sourceNames) {
  if (!existsSync(path.join(upstreamSrc, name))) fail(`missing upstream source ${name}`);
}

let modelRoot = '';
if (opts.modelTar && opts.modelDir) fail('use only one of --model-tar / --model-dir');
if (opts.modelTar) {
  if (!existsSync(opts.modelTar)) fail(`model tar not found: ${opts.modelTar}`);
  const tarHash = sha256File(opts.modelTar);
  if (tarHash !== manifest.modelVersion) {
    fail(`model tar sha256 mismatch: expected ${manifest.modelVersion}, got ${tarHash}`);
  }
  modelRoot = path.join(opts.buildDir, 'model');
  mkdirSync(modelRoot, { recursive: true });
  const untar = spawnSync('tar', ['-xzf', opts.modelTar, '-C', modelRoot], { stdio: 'inherit' });
  if (untar.error) fail(`cannot extract model tar: ${untar.error.message}`);
  if (untar.status !== 0) fail(`tar exited with ${untar.status}`);
} else {
  modelRoot = opts.modelDir ? path.resolve(opts.modelDir) : path.join(opts.buildDir, 'model');
}
const modelCandidates = [
  path.join(modelRoot, 'src', 'rnnoise_data.c'),
  path.join(modelRoot, 'rnnoise_data.c'),
];
const modelC = modelCandidates.find((file) => existsSync(file));
if (!modelC) {
  fail(
    `model not found: pass --model-dir or --model-tar (looked for src/rnnoise_data.c under ${modelRoot})`,
  );
}
const modelSrcDir = path.dirname(modelC);
const modelH = path.join(modelSrcDir, 'rnnoise_data.h');
if (!existsSync(modelH)) fail(`missing model header ${modelH}`);
if (sha256File(modelC) !== manifest.modelDataSha256) {
  fail('rnnoise_data.c sha256 mismatch (must be the default full model, not little)');
}
if (sha256File(modelH) !== manifest.modelHeaderSha256) {
  fail('rnnoise_data.h sha256 mismatch');
}
console.log(`[2/5] sources ${manifest.upstreamCommit.slice(0, 7)}, model ${manifest.modelVersion.slice(0, 8)}`);

// 3. 编译并运行原生对照
const env = {
  ...process.env,
  TMP: path.join(opts.buildDir, 'tmp'),
  TEMP: path.join(opts.buildDir, 'tmp'),
  TMPDIR: path.join(opts.buildDir, 'tmp'),
  ZIG_LOCAL_CACHE_DIR: path.join(opts.buildDir, 'zig-cache-local'),
  ZIG_GLOBAL_CACHE_DIR: path.join(opts.buildDir, 'zig-cache-global'),
};
const upstreamSources = sourceNames.map((name) => path.join(upstreamSrc, name));
const orderedSources = [
  ...upstreamSources.filter((file) => !file.endsWith('rnnoise_tables.c')),
  modelC,
  path.join(upstreamSrc, 'rnnoise_tables.c'),
];
const includeArgs = [`-I${upstreamInc}`, `-I${upstreamSrc}`, `-I${modelSrcDir}`];
const nativeRef = path.join(here, 'native_ref.c');
const hxSource = path.join(here, 'hx_rnnoise.c');
const exeSuffix = process.platform === 'win32' ? '.exe' : '';
const nativeExe = path.join(opts.buildDir, `native_ref${exeSuffix}`);

runZig(
  opts.zig,
  ['cc', '-O3', ...includeArgs, '-o', nativeExe, nativeRef, ...orderedSources, '-lm'],
  env,
  'native compile',
);

const sample = makeSample();
const sampleBuffer = float32ToBuffer(sample);
const sampleSha = createHash('sha256').update(sampleBuffer).digest('hex');
if (sampleSha !== manifest.w01.sampleSha256) {
  fail(`sample.mjs output changed: ${sampleSha} (manifest expects ${manifest.w01.sampleSha256})`);
}
const sampleFile = path.join(opts.buildDir, 'sample.f32');
const nativeFile = path.join(opts.buildDir, 'native.f32');
writeFileSync(sampleFile, sampleBuffer);
const nativeRun = spawnSync(nativeExe, [sampleFile, nativeFile], { stdio: 'inherit' });
if (nativeRun.error) fail(`native reference failed to run: ${nativeRun.error.message}`);
if (nativeRun.status !== 0) fail(`native reference exited with ${nativeRun.status}`);
const nativeOut = bufferToFloat32(readFileSync(nativeFile));
console.log(
  `[3/5] native reference: ${nativeOut.length} samples, sha256 ${sha256File(nativeFile).slice(0, 16)}…`,
);

// 4. 编译 WASM 并核对锁定清单
mkdirSync(path.dirname(opts.out), { recursive: true });
runZig(
  opts.zig,
  [
    'cc',
    '-target',
    manifest.target,
    '-mexec-model=reactor',
    '-O3',
    ...includeArgs,
    '-Wl,--no-entry',
    '-Wl,--export-memory',
    `-Wl,-z,stack-size=${manifest.stackSize}`,
    '-Wl,--strip-all',
    '-o',
    opts.out,
    hxSource,
    ...orderedSources,
  ],
  env,
  'wasm compile',
);
const wasmBytes = readFileSync(opts.out);
const wasmSha = createHash('sha256').update(wasmBytes).digest('hex');
if (wasmBytes.byteLength !== manifest.wasmSize || wasmSha !== manifest.wasmSha256) {
  fail(
    `wasm asset mismatch: size ${wasmBytes.byteLength} sha256 ${wasmSha} (manifest ${manifest.wasmSize} / ${manifest.wasmSha256})`,
  );
}
const module = new WebAssembly.Module(wasmBytes);
const importList = WebAssembly.Module.imports(module)
  .map((entry) => `${entry.module}.${entry.name}`)
  .sort();
const exportList = WebAssembly.Module.exports(module).map((entry) => entry.name);
if (JSON.stringify(importList) !== JSON.stringify([...manifest.imports].sort())) {
  fail(`wasm imports mismatch: ${JSON.stringify(importList)}`);
}
if (JSON.stringify([...exportList].sort()) !== JSON.stringify([...manifest.exports].sort())) {
  fail(`wasm exports mismatch: ${JSON.stringify(exportList)}`);
}
console.log(`[4/5] wasm: ${wasmBytes.byteLength} bytes, sha256 ${wasmSha}`);

// 5. W01 / W02 数值对照
const wasm = instantiateRnnoise(module);
const wasmOut = runFresh(wasm, sample).output;
const metrics = compareWaveforms(wasmOut, nativeOut);
const limits = manifest.w01.thresholds;
const segmentMaxDiff = Math.max(
  ...metrics.segments.map((segment) => Math.abs(segment.rmsWasm - segment.rmsNative)),
);
if (metrics.length !== sample.length || metrics.frames !== manifest.w01.frames) {
  fail(`W01 length/frames mismatch: ${metrics.length}/${metrics.frames}`);
}
if (metrics.nonFinite !== 0) fail(`W01 non-finite output: ${metrics.nonFinite}`);
if (metrics.maxAbsDiff > limits.maxAbsDiff) {
  fail(`W01 maxAbsDiff ${metrics.maxAbsDiff} > ${limits.maxAbsDiff}`);
}
if (metrics.rmse > limits.rmse) fail(`W01 rmse ${metrics.rmse} > ${limits.rmse}`);
if (metrics.rmsRatio < limits.rmsRatioMin || metrics.rmsRatio > limits.rmsRatioMax) {
  fail(`W01 rmsRatio ${metrics.rmsRatio} outside [${limits.rmsRatioMin}, ${limits.rmsRatioMax}]`);
}
if (segmentMaxDiff > limits.segmentRmsMaxDiff) {
  fail(`W01 segment RMS diff ${segmentMaxDiff} > ${limits.segmentRmsMaxDiff}`);
}

const bStart = SAMPLE_RATE * 1;
const bEnd = bStart + 480 * 60;
const b = sample.subarray(bStart, bEnd);
const streamA = createStream(wasm);
try {
  streamA.process(new Float32Array(480 * 20).fill(0.8));
  streamA.reset();
  const outA = streamA.process(b);
  const freshB = runFresh(wasm, b).output;
  let w02MaxDiff = 0;
  for (let i = 0; i < outA.length; i++) {
    const diff = Math.abs(outA[i] - freshB[i]);
    if (diff > w02MaxDiff) w02MaxDiff = diff;
  }
  if (w02MaxDiff > manifest.w02.threshold) {
    fail(`W02 reset diff ${w02MaxDiff} > ${manifest.w02.threshold}`);
  }
  console.log(`[5/5] W01 ok (maxAbsDiff ${metrics.maxAbsDiff}, rmse ${metrics.rmse}); W02 diff ${w02MaxDiff}`);
} finally {
  streamA.destroy();
}

console.log(
  JSON.stringify(
    {
      wasmSha256: wasmSha,
      wasmSize: wasmBytes.byteLength,
      memoryInitialBytes: wasm.memory.buffer.byteLength,
      imports: importList,
      exports: exportList,
      w01: {
        frames: metrics.frames,
        maxAbsDiff: metrics.maxAbsDiff,
        rmse: metrics.rmse,
        rmsRatio: metrics.rmsRatio,
        peakWasm: metrics.peakWasm,
        peakNative: metrics.peakNative,
        segmentMaxRmsDiff: segmentMaxDiff,
      },
    },
    null,
    2,
  ),
);
