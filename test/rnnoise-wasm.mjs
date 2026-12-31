// node --experimental-strip-types --test test/rnnoise-wasm.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RNNOISE_MANIFEST } from '../src/audio/rnnoise/manifest.ts';
import {
  createRnnoiseImports,
  probeRnnoiseModule,
} from '../src/audio/rnnoise/probe.ts';
import {
  clearRnnoiseAssetCache,
  loadRnnoiseModule,
  rnnoiseAssetSpec,
} from '../src/audio/rnnoise/loader.ts';
import { MicError } from '../src/audio/mic-processing.ts';
import { makeSample, float32ToBuffer, bufferToFloat32 } from '../tools/rnnoise/sample.mjs';
import {
  compareWaveforms,
  createStream,
  instantiateRnnoise,
} from '../tools/rnnoise/parity.mjs';

const wasmPath = fileURLToPath(new URL('../src/audio/rnnoise/rnnoise.wasm', import.meta.url));
const fixturePath = fileURLToPath(new URL('./fixtures/rnnoise-native-ref.f32', import.meta.url));
const jsonManifestPath = fileURLToPath(new URL('../tools/rnnoise/manifest.json', import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(wasmPath));
const module = new WebAssembly.Module(wasmBytes);
const manifestJson = JSON.parse(readFileSync(jsonManifestPath, 'utf8'));

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeEnv(overrides = {}) {
  const counts = { fetch: 0, compileStreaming: 0, compile: 0 };
  const env = {
    fetch: async (url) => {
      counts.fetch++;
      return new Response(wasmBytes, {
        status: 200,
        headers: { 'content-type': 'application/wasm' },
      });
    },
    compileStreaming: async (response) => {
      counts.compileStreaming++;
      return WebAssembly.compile(await response.arrayBuffer());
    },
    compile: async (bytes) => {
      counts.compile++;
      return WebAssembly.compile(bytes);
    },
    ...overrides,
  };
  return { env, counts };
}

async function expectMicError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof MicError, `expected MicError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test('清单锁定：WASM 摘要/大小、导入导出与 JSON 清单一致', async () => {
  assert.equal(sha256(wasmBytes), RNNOISE_MANIFEST.wasmSha256);
  assert.equal(wasmBytes.byteLength, RNNOISE_MANIFEST.wasmSize);
  assert.equal(RNNOISE_MANIFEST.wasmSha256, manifestJson.wasmSha256);
  assert.equal(RNNOISE_MANIFEST.wasmSize, manifestJson.wasmSize);
  for (const key of [
    'version',
    'abiVersion',
    'frameSize',
    'upstreamRepo',
    'upstreamCommit',
    'modelVersion',
    'toolchain',
    'wasmFile',
    'imports',
    'exports',
  ]) {
    assert.deepEqual(RNNOISE_MANIFEST[key], manifestJson[key], key);
  }
  const imports = WebAssembly.Module.imports(module)
    .map((entry) => `${entry.module}.${entry.name}`)
    .sort();
  assert.deepEqual(imports, [...manifestJson.imports].sort());
  const exports = WebAssembly.Module.exports(module).map((entry) => entry.name);
  assert.deepEqual([...exports].sort(), [...manifestJson.exports].sort());
  const result = await probeRnnoiseModule(module);
  assert.equal(result.abiVersion, 1);
  assert.equal(result.frameSize, 480);
  const probe = instantiateRnnoise(module);
  assert.equal(probe.memory.buffer.byteLength, manifestJson.memoryInitialBytes);
  assert.equal(manifestJson.stackSize, 262144);
});

test('A01 加载器：并发去重、失败清理、摘要/MIME/HTML/大小校验与超时隔离', async () => {
  clearRnnoiseAssetCache();
  const { env, counts } = makeEnv();
  const spec = rnnoiseAssetSpec('https://assets.test/dedupe.wasm');
  const [a, b] = await Promise.all([
    loadRnnoiseModule(spec, { env }),
    loadRnnoiseModule(spec, { env }),
  ]);
  assert.equal(a.module, b.module);
  assert.equal(counts.fetch, 1);
  assert.equal(counts.compileStreaming, 1);
  assert.equal(counts.compile, 0);

  // 失败清掉缓存，下一次允许重试
  let failOnce = true;
  const retryEnv = {
    fetch: async () => {
      if (failOnce) {
        failOnce = false;
        return new Response('nope', { status: 404 });
      }
      return new Response(wasmBytes, {
        status: 200,
        headers: { 'content-type': 'application/wasm' },
      });
    },
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  const retrySpec = rnnoiseAssetSpec('https://assets.test/retry.wasm');
  await expectMicError(loadRnnoiseModule(retrySpec, { env: retryEnv }), 'asset-fetch');
  const retried = await loadRnnoiseModule(retrySpec, { env: retryEnv });
  assert.equal(retried.frameSize, 480);

  // 同大小但摘要不符：不能运行
  const tampered = new Uint8Array(wasmBytes);
  tampered[100] ^= 0x01;
  const tamperedEnv = {
    fetch: async () =>
      new Response(tampered, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  await expectMicError(
    loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/tampered.wasm'), { env: tamperedEnv }),
    'wasm-invalid',
  );

  // HTML、错误魔数、截断大小
  const htmlEnv = {
    fetch: async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  await expectMicError(
    loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/html.wasm'), { env: htmlEnv }),
    'asset-fetch',
  );
  const badMagicEnv = {
    fetch: async () =>
      new Response(new Uint8Array(64), {
        status: 200,
        headers: { 'content-type': 'application/wasm' },
      }),
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  await expectMicError(
    loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/magic.wasm'), { env: badMagicEnv }),
    'wasm-invalid',
  );
  const shortEnv = {
    fetch: async () =>
      new Response(wasmBytes.subarray(0, 4096), {
        status: 200,
        headers: { 'content-type': 'application/wasm' },
      }),
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  await expectMicError(
    loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/short.wasm'), { env: shortEnv }),
    'wasm-invalid',
  );

  // MIME 不是 application/wasm：跳过流式，走字节编译一次
  const { env: octetEnv, counts: octetCounts } = makeEnv({
    fetch: async () =>
      new Response(wasmBytes, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
  });
  await loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/octet.wasm'), { env: octetEnv });
  assert.equal(octetCounts.compileStreaming, 0);
  assert.equal(octetCounts.compile, 1);

  // 流式编译失败时用保留的字节再编译一次
  const { env: fallbackEnv, counts: fallbackCounts } = makeEnv({
    compileStreaming: async () => {
      fallbackCounts.compileStreaming++;
      throw new Error('stream failed');
    },
  });
  await loadRnnoiseModule(rnnoiseAssetSpec('https://assets.test/stream-fallback.wasm'), {
    env: fallbackEnv,
  });
  assert.equal(fallbackCounts.compileStreaming, 1);
  assert.equal(fallbackCounts.compile, 1);

  // 超时只让当前调用失效，底层任务仍可被后续调用复用
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let slowFetches = 0;
  const slowEnv = {
    fetch: async () => {
      slowFetches++;
      await gate;
      return new Response(wasmBytes, {
        status: 200,
        headers: { 'content-type': 'application/wasm' },
      });
    },
    compileStreaming: undefined,
    compile: async (bytes) => WebAssembly.compile(bytes),
  };
  const slowSpec = rnnoiseAssetSpec('https://assets.test/slow.wasm');
  await expectMicError(
    loadRnnoiseModule(slowSpec, { env: slowEnv, timeoutMs: 10 }),
    'asset-timeout',
  );
  release();
  const reused = await loadRnnoiseModule(slowSpec, { env: slowEnv, timeoutMs: 1000 });
  assert.equal(reused.frameSize, 480);
  assert.equal(slowFetches, 1);
});

test('W01 真实 WASM 与同版原生输出：长度、波形误差、峰值与分段能量在阈值内', () => {
  const sample = makeSample();
  const sampleBuffer = float32ToBuffer(sample);
  assert.equal(sha256(sampleBuffer), manifestJson.w01.sampleSha256);
  const nativeBuffer = readFileSync(fixturePath);
  assert.equal(sha256(nativeBuffer), manifestJson.w01.nativeFixtureSha256);
  const nativeOut = bufferToFloat32(nativeBuffer);
  const wasm = instantiateRnnoise(module);
  const stream = createStream(wasm);
  let wasmOut;
  try {
    wasmOut = stream.process(sample);
    assert.equal(stream.frames, manifestJson.w01.frames);
    assert.equal(stream.probabilities.length, manifestJson.w01.frames);
    for (const p of stream.probabilities) {
      assert.ok(Number.isFinite(p) && p >= 0 && p <= 1);
    }
  } finally {
    stream.destroy();
  }
  const metrics = compareWaveforms(wasmOut, nativeOut);
  const thresholds = manifestJson.w01.thresholds;
  assert.equal(metrics.length, sample.length);
  assert.equal(metrics.frames, manifestJson.w01.frames);
  assert.equal(metrics.nonFinite, 0);
  assert.ok(metrics.maxAbsDiff > 0, '必须实际运行模型，而不是逐点恒等');
  assert.ok(metrics.maxAbsDiff <= thresholds.maxAbsDiff);
  assert.ok(metrics.rmse <= thresholds.rmse);
  assert.ok(metrics.rmsRatio >= thresholds.rmsRatioMin);
  assert.ok(metrics.rmsRatio <= thresholds.rmsRatioMax);
  assert.ok(metrics.peakWasm > 0.01 && metrics.peakNative > 0.01);
  assert.ok(Math.abs(metrics.peakWasm - metrics.peakNative) < 1e-4);
  for (const segment of metrics.segments) {
    assert.ok(
      Math.abs(segment.rmsWasm - segment.rmsNative) <= thresholds.segmentRmsMaxDiff,
      `segment ${segment.from}-${segment.to}`,
    );
  }
  // 与清单记录的标定值一致（防止阈值被悄悄放宽）
  assert.ok(Math.abs(metrics.maxAbsDiff - manifestJson.w01.maxAbsDiff) < 1e-9);
  assert.ok(Math.abs(metrics.rmse - manifestJson.w01.rmse) < 1e-12);
  assert.ok(Math.abs(metrics.rmsRatio - manifestJson.w01.rmsRatio) < 1e-12);
});

test('W02 重置一致性与并行实例隔离', () => {
  const sample = makeSample();
  const b = sample.subarray(48000, 76800);
  const wasm = instantiateRnnoise(module);
  const freshB = createStream(wasm);
  let reference;
  try {
    reference = freshB.process(b);
  } finally {
    freshB.destroy();
  }

  const streamA = createStream(wasm);
  let afterReset;
  try {
    streamA.process(new Float32Array(480 * 20).fill(0.8));
    streamA.reset();
    afterReset = streamA.process(b);
  } finally {
    streamA.destroy();
  }
  let resetDiff = 0;
  for (let i = 0; i < reference.length; i++) {
    resetDiff = Math.max(resetDiff, Math.abs(afterReset[i] - reference[i]));
  }
  assert.ok(resetDiff <= manifestJson.w02.threshold, `reset diff ${resetDiff}`);

  // 两个句柄交替处理不同输入，结果仍与各自单独运行一致
  const other = Float32Array.from(b, (v, i) => (i % 2 ? -v : v * 0.5));
  const otherFresh = createStream(wasm);
  let otherReference;
  try {
    otherReference = otherFresh.process(other);
  } finally {
    otherFresh.destroy();
  }
  const c = createStream(wasm);
  const d = createStream(wasm);
  try {
    const outC = new Float32Array(other.length);
    const outD = new Float32Array(reference.length);
    for (let offset = 0; offset < reference.length; offset += 480) {
      outC.set(c.process(other.subarray(offset, offset + 480)), offset);
      outD.set(d.process(b.subarray(offset, offset + 480)), offset);
    }
    let maxC = 0;
    let maxD = 0;
    for (let i = 0; i < outC.length; i++) {
      maxC = Math.max(maxC, Math.abs(outC[i] - otherReference[i]));
      maxD = Math.max(maxD, Math.abs(outD[i] - reference[i]));
    }
    assert.ok(maxC <= manifestJson.w02.threshold, `parallel C diff ${maxC}`);
    assert.ok(maxD <= manifestJson.w02.threshold, `parallel D diff ${maxD}`);
  } finally {
    c.destroy();
    d.destroy();
  }
});

test('W03 真实 WASM：无效句柄被拒绝，未知导入与越界 random_get 不吞掉', () => {
  const wasm = instantiateRnnoise(module);
  const ex = wasm.exports;
  assert.equal(ex.hx_input_ptr(0), 0);
  assert.equal(ex.hx_output_ptr(0), 0);
  assert.equal(ex.hx_process(0), -1);
  assert.notEqual(ex.hx_reset(0), 0);
  assert.doesNotThrow(() => ex.hx_destroy(0));

  assert.throws(
    () => createRnnoiseImports(['wasi_snapshot_preview1.fd_write']),
    (error) => error instanceof MicError && error.code === 'abi-mismatch',
  );
  assert.throws(
    () => createRnnoiseImports(['env.malloc']),
    (error) => error instanceof MicError && error.code === 'abi-mismatch',
  );

  const holder = { memory: null };
  const imports = createRnnoiseImports(['wasi_snapshot_preview1.random_get'], holder);
  const randomGet = imports.wasi_snapshot_preview1.random_get;
  assert.equal(randomGet(0, 4), 21);
  holder.memory = new WebAssembly.Memory({ initial: 1 });
  assert.equal(randomGet(65535, 4), 21);
  assert.equal(randomGet(1024, 4), 0);
  const bytes = new Uint8Array(holder.memory.buffer, 1024, 4);
  assert.ok(bytes.some((b) => b !== 0), 'random_get 必须实际写入字节');
});
