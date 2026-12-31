// node --experimental-strip-types --test test/rnnoise-frames.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENCODE_TIMESTAMP_STEP_US, nextEncodeTimestamp } from '../src/audio/mic-timing.ts';

const registered = new Map();
class FakeProcessor {
  constructor() {
    this.port = {
      onmessage: null,
      messages: [],
      postMessage: (data) => this.port.messages.push(data),
    };
  }
}
globalThis.AudioWorkletProcessor = FakeProcessor;
globalThis.sampleRate = 48000;
globalThis.registerProcessor = (name, ctor) => registered.set(name, ctor);
await import('../src/audio/rnnoise/rnnoise-worklet.js');
await import('../src/audio/capture-worklet.js');
const RnnoiseCtor = registered.get('hx-rnnoise');
const CaptureCtor = registered.get('huixiang-capture');

function makeProcessor(engine, extra = {}) {
  const proc = new RnnoiseCtor({
    processorOptions: { sampleRate: 48000, version: 'test', testEngine: engine, ...extra },
  });
  return proc;
}

function send(proc, msg) {
  proc.port.onmessage({ data: msg });
}

function feed(proc, samples, chunks) {
  const out = [];
  let pos = 0;
  let ci = 0;
  while (pos < samples.length) {
    const size = Math.min(chunks[ci % chunks.length], samples.length - pos);
    ci++;
    const input = samples.slice(pos, pos + size);
    const output = [new Float32Array(size), new Float32Array(size)];
    proc.process([[input]], [output]);
    assert.equal(output[1].every((v) => v === 0), true, 'second output channel stays silent');
    out.push(...output[0]);
    pos += size;
  }
  return Float32Array.from(out);
}

function filled(n, value) {
  return Float32Array.from({ length: n }, () => value);
}

test('F01 任意块长：固定 480 点延迟、调用次数与余量正确、无重复漏点', () => {
  const sizes = [1, 64, 127, 128, 129, 256, 479, 480, 481, 960, 1024];
  for (const size of sizes) {
    let calls = 0;
    const proc = makeProcessor({
      process(input, output) {
        calls++;
        output.set(input);
        return 0.5;
      },
    });
    calls = 0;
    assert.equal(proc.port.messages[0].type, 'ready');
    send(proc, { type: 'arm', epoch: 1 });
    assert.equal(proc.port.messages.at(-1).type, 'armed');
    const n = size * 3 + 137;
    const input = Float32Array.from({ length: n }, (_, i) => ((i % 301) - 150) / 512);
    const output = feed(proc, input, [size]);
    assert.equal(output.length, n);
    assert.equal(calls, Math.floor(n / 480));
    assert.equal(proc.position, n % 480);
    for (let i = 0; i < Math.min(480, n); i++) assert.equal(output[i], 0);
    for (let i = 480; i < n; i++) {
      assert.ok(Math.abs(output[i] - input[i - 480]) < 1e-7, `size ${size} index ${i}`);
    }
  }
});

test('F01 固定种子随机切块累计行为一致', () => {
  let seed = 0x12345678;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  let calls = 0;
  const proc = makeProcessor({
    process(input, output) {
      calls++;
      output.set(input);
      return 0.5;
    },
  });
  calls = 0;
  send(proc, { type: 'arm', epoch: 9 });
  const n = 12_345;
  const input = Float32Array.from({ length: n }, (_, i) => ((i * 17) % 1000 - 500) / 1024);
  const chunks = [];
  let total = 0;
  while (total < n) {
    const c = 1 + (rand() % 700);
    chunks.push(c);
    total += c;
  }
  const output = feed(proc, input, chunks);
  assert.equal(output.length, n);
  assert.equal(calls, Math.floor(n / 480));
  assert.equal(proc.position, n % 480);
  for (let i = 480; i < n; i++) assert.ok(Math.abs(output[i] - input[i - 480]) < 1e-7);
});

test('F02 48,000 采样：100 次模型处理、50 个 960 点采集块、时间戳步长 20,000µs', () => {
  let calls = 0;
  const proc = makeProcessor({
    process(input, output) {
      calls++;
      output.set(input);
      return 0.5;
    },
  });
  calls = 0;
  send(proc, { type: 'arm', epoch: 5 });
  const procOut = [];
  const total = 48_000;
  for (let pos = 0; pos < total; pos += 128) {
    const size = Math.min(128, total - pos);
    const input = filled(size, 0.25);
    const output = [new Float32Array(size)];
    proc.process([[input]], [output]);
    procOut.push(...output[0]);
  }
  assert.equal(calls, 100);

  const capture = new CaptureCtor();
  capture.port.onmessage({ data: { type: 'arm', epoch: 5 } });
  assert.equal(capture.port.messages.at(-1).type, 'armed');
  const pcmBlocks = [];
  for (let pos = 0; pos < total; pos += 128) {
    capture.process([[Float32Array.from(procOut.slice(pos, Math.min(total, pos + 128)))]]);
  }
  for (const m of capture.port.messages) if (m.type === 'pcm') pcmBlocks.push(m);
  assert.equal(pcmBlocks.length, 50);
  let ts = 0;
  for (const block of pcmBlocks) {
    assert.equal(block.epoch, 5);
    assert.equal(block.pcm.byteLength, 1920);
    assert.equal(block.pcm.byteLength / 2, 960);
    block.ts = ts;
    ts = nextEncodeTimestamp(ts);
  }
  assert.equal(ENCODE_TIMESTAMP_STEP_US, 20_000);
  assert.equal(pcmBlocks[49].ts, 49 * 20_000);
});

test('F03 幅值边界、NaN/Infinity、过载与多声道', () => {
  let resets = 0;
  const proc = makeProcessor({
    reset() {
      resets++;
      return 0;
    },
  });
  send(proc, { type: 'arm', epoch: 1 });
  const values = [-1, 1, -0.5, 0.5, 1e-6, -1e-6, 2, -2, NaN, Infinity, -Infinity, 0];
  const input = Float32Array.from(values);
  const output = new Float32Array(values.length);
  proc.process([[input, filled(values.length, 0.9)]], [[output]]);
  assert.ok(proc.invalidCount >= 3);
  for (const v of output) assert.ok(Number.isFinite(v));
  // 全部在第一帧输入区，尚在延迟缓冲内；再喂 480 个零把输出推出来。
  const tail = new Float32Array(480);
  const out2 = new Float32Array(480);
  proc.process([[tail]], [[out2]]);
  const all = [...output, ...out2];
  assert.deepEqual(Array.from(all.slice(480, 480 + values.length)).map((v) => (Object.is(v, -0) ? 0 : v)), [
    -1,
    32767 / 32768,
    -0.5,
    0.5,
    Math.fround(1e-6),
    -Math.fround(1e-6),
    32767 / 32768,
    -1,
    0,
    0,
    0,
    0,
  ]);

  // 输入通道消失：当次静音并清空历史，恢复后不泄漏旧音。
  const marker = new Float32Array(960).fill(0.5);
  const before = new Float32Array(960);
  proc.process([[marker]], [[before]]);
  const lost = new Float32Array(128);
  proc.process([[]], [[lost]]);
  assert.ok(lost.every((v) => v === 0));
  assert.ok(resets >= 1);
  send(proc, { type: 'pause' });
  send(proc, { type: 'arm', epoch: 2 });
  const b = new Float32Array(1440).fill(-0.25);
  const outB = new Float32Array(1440);
  proc.process([[b]], [[outB]]);
  assert.ok(outB.every((v) => v === 0 || v === -0.25));
  assert.equal(outB.includes(0.5), false);
});

test('F04 输入剩余 1、479 点时重置，清空不补发、恢复后无上一段声音', () => {
  for (const remaining of [1, 479]) {
    let calls = 0;
    const proc = makeProcessor({
      process(input, output) {
        calls++;
        output.set(input);
        return 0.5;
      },
    });
    calls = 0;
    send(proc, { type: 'arm', epoch: 1 });
    const a = new Float32Array(remaining).fill(0.5);
    const outA = new Float32Array(remaining);
    proc.process([[a]], [[outA]]);
    assert.equal(calls, 0);
    send(proc, { type: 'reset', id: 11 });
    assert.deepEqual(proc.port.messages.at(-1), { type: 'reset-done', id: 11, ok: true });
    assert.equal(proc.position, 0);
    assert.equal(calls, 0);
    send(proc, { type: 'activate' });
    const b = new Float32Array(480).fill(-0.25);
    const outB = new Float32Array(480);
    proc.process([[b]], [[outB]]);
    assert.equal(calls, 1);
    assert.ok(outB.every((v) => v === 0), '恢复后先输出静音，上一段声音不出现');
    const more = new Float32Array(480).fill(-0.25);
    const outMore = new Float32Array(480);
    proc.process([[more]], [[outMore]]);
    assert.ok(outMore.every((v) => v === -0.25));
    assert.equal([...outB, ...outMore].includes(0.5), false);
  }
});

test('F04 采集剩余 959 点时暂停/清空：arm 新编号后无残块泄漏', () => {
  const capture = new CaptureCtor();
  capture.arm = undefined;
  assert.equal(capture.process([[filled(128, 0.5)]]), true);
  assert.equal(capture.port.messages.length, 0, '初始禁发');
  capture.port.onmessage({ data: { type: 'arm', epoch: 1 } });
  capture.process([[filled(959, 0.5)]]);
  assert.equal(capture.port.messages.filter((m) => m.type === 'pcm').length, 0);
  capture.port.onmessage({ data: { type: 'disarm' } });
  assert.equal(capture.port.messages.at(-1).type, 'disarmed');
  capture.port.onmessage({ data: { type: 'arm', epoch: 2 } });
  capture.process([[filled(960, -0.25)]]);
  const pcm = capture.port.messages.filter((m) => m.type === 'pcm');
  assert.equal(pcm.length, 1);
  assert.equal(pcm[0].epoch, 2);
  const view = new Int16Array(pcm[0].pcm);
  assert.ok(view.every((v) => v < 0), '不包含上一段 0.5 的残块');
});

test('W03 处理失败/重置失败只通知一次并立即禁发，dispose 不重复释放', () => {
  let destroys = 0;
  let processCalls = 0;
  const proc = makeProcessor({
    process() {
      processCalls++;
      if (processCalls === 1) return 0;
      return -1;
    },
    destroy() {
      destroys++;
    },
  });
  send(proc, { type: 'arm', epoch: 1 });
  const out = new Float32Array(480);
  proc.process([[filled(480, 0.5)]], [[out]]);
  assert.ok(out.every((v) => v === 0));
  const errors = proc.port.messages.filter((m) => m.type === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'processor-error');
  proc.process([[filled(480, 0.5)]], [[out]]);
  send(proc, { type: 'arm', epoch: 2 });
  assert.equal(proc.port.messages.filter((m) => m.type === 'error').length, 1);
  assert.equal(destroys, 1);
  assert.equal(proc.port.messages.at(-1).ok, false);

  let resetDestroys = 0;
  let resetCalls = 0;
  const failingReset = makeProcessor({
    reset() {
      resetCalls++;
      return resetCalls === 1 ? 0 : -1;
    },
    destroy() {
      resetDestroys++;
    },
  });
  send(failingReset, { type: 'reset', id: 3 });
  assert.equal(failingReset.port.messages.filter((m) => m.type === 'error').length, 1);
  assert.equal(failingReset.port.messages.at(-1).code, 'processor-error');
  assert.equal(resetDestroys, 1);

  let disposeDestroys = 0;
  const disposable = makeProcessor({
    destroy() {
      disposeDestroys++;
    },
  });
  send(disposable, { type: 'dispose' });
  send(disposable, { type: 'dispose' });
  assert.equal(disposeDestroys, 1);
  assert.equal(disposable.port.messages.at(-1).type, 'disposed');
});

test('W03 错误版本或帧长拒绝激活并立即报错', () => {
  const badAbi = makeProcessor({ abiVersion: 2 });
  assert.equal(badAbi.port.messages[0].type, 'error');
  assert.equal(badAbi.port.messages[0].code, 'abi-mismatch');
  const badFrame = makeProcessor({ frameSize: 240 });
  assert.equal(badFrame.port.messages[0].type, 'error');
  assert.equal(badFrame.port.messages[0].code, 'abi-mismatch');
  const badRate = new RnnoiseCtor({ processorOptions: { sampleRate: 44100, testEngine: {} } });
  assert.equal(badRate.port.messages[0].type, 'error');
  assert.equal(badRate.port.messages[0].code, 'unsupported');
});

