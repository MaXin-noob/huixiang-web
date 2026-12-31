// node --experimental-strip-types --test test/rnnoise-assets.mjs
// 读取 pnpm run build 的 dist 产物；应排在 build 之后运行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RNNOISE_MANIFEST } from '../src/audio/rnnoise/manifest.ts';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const assetsDir = `${dist}/assets`;
const manifestJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('../tools/rnnoise/manifest.json', import.meta.url)), 'utf8'),
);

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

test('A02 发布资产与清单一致：内容哈希 WASM、Worklet、入口引用和版本号', () => {
  assert.equal(existsSync(dist), true, '缺少 dist，请先执行 pnpm run build');
  const assetNames = readdirSync(assetsDir);
  const wasmFiles = assetNames.filter((name) => /^rnnoise-[A-Za-z0-9_-]+\.wasm$/.test(name));
  assert.equal(wasmFiles.length, 1, `应只有一个带内容哈希的 WASM 资产: ${wasmFiles.join(',')}`);
  const wasmPath = `${assetsDir}/${wasmFiles[0]}`;
  assert.equal(sha256File(wasmPath), RNNOISE_MANIFEST.wasmSha256);
  assert.equal(sha256File(wasmPath), manifestJson.wasmSha256);
  assert.equal(readFileSync(wasmPath).byteLength, RNNOISE_MANIFEST.wasmSize);

  const workletFiles = assetNames.filter((name) => /^rnnoise-worklet-[A-Za-z0-9_-]+\.js$/.test(name));
  assert.equal(workletFiles.length, 1, `应只有一个带内容哈希的 Worklet 资产: ${workletFiles.join(',')}`);
  const workletSource = readFileSync(`${assetsDir}/${workletFiles[0]}`, 'utf8');
  assert.match(workletSource, /registerProcessor\('hx-rnnoise'/);
  assert.match(workletSource, /typeof ex\._initialize !== 'function'/);
  assert.match(workletSource, /random_get/);
  assert.match(workletSource, /proc_exit/);
  assert.doesNotMatch(workletSource, /from\s+['"]\.\.?\//, 'Worklet 不能依赖裸模块导入');

  const jsFiles = assetNames.filter((name) => name.endsWith('.js'));
  const entrySources = jsFiles
    .filter((name) => name !== workletFiles[0])
    .map((name) => ({ name, source: readFileSync(`${assetsDir}/${name}`, 'utf8') }));
  const referencing = entrySources.filter(
    (item) => item.source.includes(wasmFiles[0]) && item.source.includes(workletFiles[0]),
  );
  assert.ok(referencing.length >= 1, '入口脚本必须引用同版本配对的 WASM 与 Worklet');
  assert.ok(
    referencing.some((item) => item.source.includes(RNNOISE_MANIFEST.version)),
    '入口脚本缺少版本号',
  );
  for (const item of entrySources) {
    assert.doesNotMatch(item.source, /\/rnnoise\.wasm/, `${item.name} 不能使用未哈希 WASM URL`);
    assert.doesNotMatch(item.source, /\/rnnoise-worklet\.js/, `${item.name} 不能使用未哈希 Worklet URL`);
  }

  const indexHtml = readFileSync(`${dist}/index.html`, 'utf8');
  assert.doesNotMatch(indexHtml, /rnnoise/i, 'AI 资产不能在首屏强制预加载');

  const sw = readFileSync(`${dist}/sw.js`, 'utf8');
  assert.doesNotMatch(sw, /rnnoise/i, 'AI 资产不能加入所有人的 PWA 预缓存');
});

test('A02 清单双份一致，模型/上游元数据可追踪', () => {
  for (const key of [
    'version',
    'abiVersion',
    'frameSize',
    'upstreamRepo',
    'upstreamCommit',
    'modelVersion',
    'toolchain',
    'wasmFile',
    'wasmSha256',
    'wasmSize',
    'imports',
    'exports',
  ]) {
    assert.deepEqual(RNNOISE_MANIFEST[key], manifestJson[key], key);
  }
  assert.deepEqual(RNNOISE_MANIFEST.w01.thresholds, manifestJson.w01.thresholds);
  for (const key of [
    'sampleSha256',
    'nativeFixtureSha256',
    'frames',
    'maxAbsDiff',
    'rmse',
    'rmsWasm',
    'rmsNative',
    'rmsRatio',
    'peakWasm',
    'peakNative',
  ]) {
    assert.equal(RNNOISE_MANIFEST.w01[key], manifestJson.w01[key], `w01.${key}`);
  }
  assert.equal(RNNOISE_MANIFEST.w02.maxAbsDiff, manifestJson.w02.maxAbsDiff);
  assert.equal(RNNOISE_MANIFEST.w02.threshold, manifestJson.w02.threshold);
  assert.equal(RNNOISE_MANIFEST.upstreamCommit.length, 40);
  assert.equal(RNNOISE_MANIFEST.modelVersion.length, 64);
  assert.equal(RNNOISE_MANIFEST.wasmSha256.length, 64);
  assert.match(RNNOISE_MANIFEST.wasmSha256, /^[0-9a-f]{64}$/);
  assert.ok(manifestJson.w01.thresholds.maxAbsDiff > 0);
  assert.ok(manifestJson.w01.thresholds.rmse > 0);
});
