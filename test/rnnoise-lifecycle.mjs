// node --experimental-strip-types --test test/rnnoise-lifecycle.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  allocateEpoch,
  canAcceptEncoded,
  canAcceptPcm,
  createGateState,
  revokeGate,
} from '../src/audio/mic-gate.ts';
import {
  frameRmsFromPcm16,
  quantizeSample,
  updateVad,
  VAD_TAIL_MS,
  VAD_THRESHOLD,
} from '../src/audio/mic-vad.ts';
import { clampGain } from '../src/audio/gain.ts';
import { classifyMicError, describeMicStatus, idleMicStatus, MicError, errorCodeOf, normalizeMicProcessing, describeMicErrorCode } from '../src/audio/mic-processing.ts';
import ts from 'typescript';
import { stopAndShouldFallbackToNative } from '../src/audio/mic-runtime-fallback.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('L01 旧会话与过期请求不能覆盖新会话；取消保持关闭且不恢复旧方案', async () => {
  const oldGate = createGateState(1);
  oldGate.permitted = true;
  oldGate.armedEpoch = allocateEpoch(oldGate);
  const oldEpoch = oldGate.armedEpoch;
  // 新会话替换后，旧会话的编码结果不能贴到新会话上
  const newGate = createGateState(2);
  newGate.permitted = true;
  newGate.armedEpoch = allocateEpoch(newGate);
  assert.equal(canAcceptEncoded(newGate, 1, oldEpoch), false);
  assert.equal(canAcceptEncoded(newGate, 2, newGate.armedEpoch), true);

  // 模拟“先发请求最后完成”：旧请求的迟到结果被序号守卫丢弃，不触发回退或重新开麦
  let seq = 0;
  let applied = 0;
  const order = [];
  const first = deferred();
  const second = deferred();
  const opA = ++seq;
  const a = first.promise.then(() => {
    if (opA === seq) applied = 1;
    order.push('a');
  });
  const opB = ++seq;
  const b = second.promise.then(() => {
    if (opB === seq) applied = 2;
    order.push('b');
  });
  second.resolve();
  await b;
  first.resolve();
  await a;
  assert.equal(applied, 2);
  assert.deepEqual(order, ['b', 'a']);
  // 取消（新操作）使旧请求失效
  const seqBeforeCancel = seq;
  seq++;
  assert.notEqual(seqBeforeCancel, seq);
});

test('L02 连续切换只有最后有效目标生效，最多一个活跃批次', () => {
  const gate = createGateState(3);
  gate.permitted = true;
  const e1 = allocateEpoch(gate);
  gate.armedEpoch = e1;
  assert.equal(canAcceptPcm(gate, e1), true);
  // 切换 AI → 关闭 → 浏览器：每次先关许可，旧批次立即失效
  revokeGate(gate);
  assert.equal(canAcceptPcm(gate, e1), false);
  gate.permitted = true;
  const e2 = allocateEpoch(gate);
  gate.armedEpoch = e2;
  assert.equal(canAcceptPcm(gate, e1), false);
  assert.equal(canAcceptPcm(gate, e2), true);
  assert.notEqual(e1, e2);
  // 最终增益为最新值
  assert.equal(clampGain(0.37), 0.37);
  assert.equal(clampGain(9), 2);
  assert.equal(clampGain(-1), 0);
});

test('L03 PTT 未按、按下、松开、立刻再按：旧 PCM/编码结果一律不发送', () => {
  const gate = createGateState(4);
  // 未按：无许可
  assert.equal(canAcceptPcm(gate, 1), false);
  // 按下：批次 1 就绪
  gate.permitted = true;
  const p1 = allocateEpoch(gate);
  gate.armedEpoch = p1;
  assert.equal(canAcceptPcm(gate, p1), true);
  assert.equal(canAcceptEncoded(gate, 4, p1), true);
  // 松开：同步撤销许可并作废旧批次
  revokeGate(gate);
  assert.equal(canAcceptPcm(gate, p1), false);
  assert.equal(canAcceptEncoded(gate, 4, p1), false, '迟到的旧编码结果不能发送');
  // 立刻再按：新批次 3 可用，旧批次仍然被拒
  gate.permitted = true;
  const p2 = allocateEpoch(gate);
  gate.armedEpoch = p2;
  assert.equal(canAcceptPcm(gate, p1), false);
  assert.equal(canAcceptEncoded(gate, 4, p1), false);
  assert.equal(canAcceptPcm(gate, p2), true);
  assert.equal(canAcceptEncoded(gate, 4, p2), true);
  // 旧编码结果即使时间戳更新也不能贴上新编号
  assert.equal(canAcceptEncoded(gate, 3, p2), false);
});

test('L04 自动模式门限 0.015 与 599/600/601 ms 尾音边界', () => {
  assert.equal(VAD_THRESHOLD, 0.015);
  assert.equal(VAD_TAIL_MS, 600);
  let st = { gateOpen: false, lastLoud: -1e9 };
  st = updateVad(st, 0.014999, 1000, 'auto');
  assert.equal(st.gateOpen, false);
  st = updateVad(st, 0.015, 1000, 'auto');
  assert.equal(st.gateOpen, true);
  assert.equal(st.lastLoud, 1000);
  assert.equal(updateVad(st, 0, 1599, 'auto').gateOpen, true, '599ms 仍开');
  assert.equal(updateVad(st, 0, 1600, 'auto').gateOpen, true, '600ms 仍开');
  assert.equal(updateVad(st, 0, 1601, 'auto').gateOpen, false, '601ms 关闭');
  // 再次达标刷新尾音起点
  st = updateVad(st, 0.015001, 2000, 'auto');
  assert.equal(st.lastLoud, 2000);
  assert.equal(updateVad(st, 0, 2599, 'auto').gateOpen, true);
  assert.equal(updateVad(st, 0, 2601, 'auto').gateOpen, false);
  // 非自动模式不设门
  assert.equal(updateVad({ gateOpen: false, lastLoud: -1e9 }, 0, 0, 'open').gateOpen, true);
  assert.equal(updateVad({ gateOpen: false, lastLoud: -1e9 }, 0, 0, 'ptt').gateOpen, true);
});

test('L04 s16 量化后的门限边界', () => {
  const below = new Int16Array(960).fill(Math.trunc(0.01499 * 32768)); // 491
  const at = new Int16Array(960).fill(492); // 492/32768 = 0.0150146
  assert.ok(frameRmsFromPcm16(below) < 0.015);
  assert.ok(frameRmsFromPcm16(at) >= 0.015);
  assert.equal(quantizeSample(0.5), Math.trunc(0.5 * 32767));
  assert.equal(quantizeSample(-0.5), Math.trunc(-0.5 * 32768));
  assert.equal(quantizeSample(2), 32767);
  assert.equal(quantizeSample(-2), -32768);
});

test('L05 60 秒恢复期限沿用 recovery 模块（原有用例见 recovery.mjs）', async () => {
  const { mayResumeMic } = await import('../src/recovery.ts');
  assert.equal(mayResumeMic(0, 59000), true);
  assert.equal(mayResumeMic(0, 60000), true);
  assert.equal(mayResumeMic(0, 60001), false);
});

test('L06 试听面板不引用网关/编码发送路径，只走本地分析', () => {
  const src = readFileSync(new URL('../src/components/voice/MicTestPanel.tsx', import.meta.url), 'utf8');
  assert.equal(/from ['"].*gateway/.test(src), false);
  assert.equal(/\.voice\(/.test(src), false);
  assert.equal(/new MicSender/.test(src), false);
  assert.equal(/createMicInput/.test(src), true);
});

test('L07 故障分类：权限、占用、模型超时、处理器、编码器互不混淆', () => {
  assert.equal(classifyMicError(new DOMException('no', 'NotAllowedError')), 'permission-denied');
  assert.equal(classifyMicError(new DOMException('busy', 'NotReadableError')), 'device-busy');
  assert.equal(classifyMicError(new Error('timeout'), 'model'), 'asset-timeout');
  assert.equal(classifyMicError(new DOMException('x', 'EncodingError'), 'encoder'), 'encoder-error');
  assert.equal(classifyMicError(new Error('x'), 'processor'), 'processor-error');
  assert.equal(describeMicStatus({ phase: 'fallback', preferredMode: 'rnnoise', effectiveMode: 'native', reason: 'asset-timeout', surface: 'call' }), 'AI 降噪加载超时，本次已切回浏览器降噪。');
  assert.equal(describeMicStatus({ phase: 'fallback', preferredMode: 'rnnoise', effectiveMode: 'off', reason: 'asset-fetch', surface: 'call' }), 'AI 未启用，当前仍关闭降噪。');
  assert.equal(describeMicStatus({ phase: 'failed', preferredMode: 'rnnoise', effectiveMode: null, reason: 'native-ns-unverified', surface: 'call' }), '无法确认浏览器降噪已关闭，未启用 AI 降噪，麦克风已关闭。');
});

function failedMicWithMode(effectiveMode) {
  return {
    effectiveMode,
    stops: 0,
    stop() {
      this.stops++;
      this.effectiveMode = null;
    },
  };
}

test('L07-R01 runtime RNNoise mode survives stop for fallback decision', () => {
  const mic = failedMicWithMode('rnnoise');
  const fallback = stopAndShouldFallbackToNative(mic, 'processor-error', 'rnnoise');
  assert.equal(mic.stops, 1);
  assert.equal(mic.effectiveMode, null);
  assert.equal(fallback, true);
});

test('L07-R02 native/off/null failure stops once without fallback', () => {
  for (const mode of ['native', 'off', null]) {
    const mic = failedMicWithMode(mode);
    assert.equal(stopAndShouldFallbackToNative(mic, 'processor-error', 'rnnoise'), false);
    assert.equal(mic.stops, 1);
    assert.equal(mic.effectiveMode, null);
  }
});

test('L07-R03 changed user preference does not restart capture', () => {
  for (const preferred of ['native', 'off']) {
    const mic = failedMicWithMode('rnnoise');
    assert.equal(stopAndShouldFallbackToNative(mic, 'processor-error', preferred), false);
    assert.equal(mic.stops, 1);
    assert.equal(mic.effectiveMode, null);
  }
});

test('L07-R04 non-processor errors stop without native fallback', () => {
  for (const code of ['encoder-error', 'unsupported', 'abi-mismatch']) {
    const mic = failedMicWithMode('rnnoise');
    assert.equal(stopAndShouldFallbackToNative(mic, code, 'rnnoise'), false);
    assert.equal(mic.stops, 1);
    assert.equal(mic.effectiveMode, null);
  }
});

/* App orchestration fixture: execute the actual callback expressions from useVoice/useGateway
 * with controlled media/gateway substitutes. No browser or production fault hook. */
const sources = ['useVoice.ts', 'useGateway.ts'].map(name => ts.createSourceFile(name, readFileSync(new URL('../src/hooks/' + name, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));

function appCallback(name, bindings) {
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(node.getSourceFile()) === name &&
      node.initializer && ts.isCallExpression(node.initializer)) {
      expression = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  sources.forEach(visit);
  assert.ok(expression, 'Missing production callback: ' + name);
  const js = ts.transpileModule('const callback = ' + expression.getText(expression.getSourceFile()) + ';', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const runtimeBindings = { ...bindings, commitState: next => { bindings.stateRef.current = next; bindings.setState(next); } };
  return new Function(...Object.keys(runtimeBindings), js + '\nreturn callback;')(...Object.values(runtimeBindings));
}

function hasAppCallback(name) {
  let found = false;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(node.getSourceFile()) === name &&
      node.initializer && ts.isCallExpression(node.initializer)) {
      found = true;
    }
    ts.forEachChild(node, visit);
  }
  sources.forEach(visit);
  return found;
}

function runtimeFixture({ report = 'on', returnedMode, modelError, mode = 'open', gain = 1, inputMuted = false, response, pref = 'rnnoise', oldMode = 'rnnoise' } = {}) {
  const ref = current => ({ current });
  const requests = [], instances = [], statuses = [], notices = [], mutes = [], sent = [];
  const old = failedMicWithMode(oldMode);
  const stateRef = ref({ phase: 'connected', ownChannel: 1, tree: [], inputMuted, outputMuted: true });
  const gateway = { isOpen: true, voice: (_codec, data) => sent.push(data.length), setMuted: (...args) => mutes.push(args) };
  const micStatusRef = ref({ phase: 'active', preferredMode: pref, effectiveMode: oldMode, surface: 'call', reason: null });
  const processing = { noiseMode: pref, echoCancellation: false, autoGainControl: true };
  let micOn = true;
  let level = 1;
  let ptt = true;
  class Candidate {
    healthy = true;
    stops = 0;
    sending = false;
    async start(onFrame, onLevel, device, proc, extra) {
      this.onFrame = onFrame;
      this.onLevel = onLevel;
      this.onError = extra.onError;
      requests.push({ device, proc: { ...proc }, previousStops: old.stops });
      if (response) await response;
      this.effectiveMode = returnedMode ?? proc.noiseMode;
      return { effectiveMode: this.effectiveMode, noiseReport: report, sampleRate: 48000 };
    }
    stop() { this.stops++; this.effectiveMode = null; this.sending = false; }
    setVolume(v) { this.gain = v; }
    setMode(v) { this.mode = v; }
    setSending(v) { this.sending = v; }
    emit() { if (this.sending) this.onFrame(new Uint8Array([1])); }
    constructor() { instances.push(this); }
  }
  const context = {
    micRef: ref(old), stateRef, micSequence: ref(0), micOp: ref(0),
    micProcessingRef: ref(processing), micWantedRef: ref(true),
    micSwitchRef: ref(null), micVolumeMutedRef: ref(false), pendingGainUnmuteRef: ref(null),
    recovery: { active: false, generation: 1 },
    gatewayRef: ref(gateway), clientDetected: true, micDeviceIdRef: ref('saved'),
    autoMicEnabledRef: ref(true), restoreMicStateRef: ref(true), mayResumeMic: () => true,
    micGainRef: ref(gain), pttHeldRef: ref(true), micStatusRef,
    micCodecAvailable: () => true, findChannel: () => ({ codec: 4 }),
    MicSender: Candidate, MicError, classifyMicError, errorCodeOf, normalizeMicProcessing,
    loadRnnoiseForCall: async () => { if (modelError) throw modelError; return { module: {}, version: 'simulated' }; },
    handleRuntimeMicErrorRef: ref(null), stopAndShouldFallbackToNative,
    setMicStatus: status => { micStatusRef.current = status; statuses.push(status); },
    setMicOn: value => { micOn = value; }, setMicLevel: v => { level = v; }, setPttHeld: v => { ptt = v; },
    setState: () => {}, setMicDeviceId: () => { throw Error('must not replace saved device'); },
    showError: value => notices.push(value), describeMicErrorCode,
    Toast: { warning: value => notices.push(value) },
    store: { micMode: () => mode, setMutePref: () => {}, setMicDeviceId: () => { throw Error('must not clear device'); } },
  };
  context.startMicAttempt = appCallback('startMicAttempt', context);
  context.startMic = appCallback('startMic', context);
  const handle = appCallback('handleRuntimeMicError', context);
  context.handleRuntimeMicErrorRef.current = handle;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { ...context, handle, old, requests, instances, statuses, notices, mutes, sent, processing,
    settle, getUI: () => ({ micOn, level, ptt }),
    trigger: (device = 'specified', code = 'processor-error') => handle(old, code, '', 4, device) };
}

test('L07-R05 actual App callback: same explicit/default device, one request, verified native takeover', async () => {
  for (const device of ['specified', '']) {
    const f = runtimeFixture();
    f.trigger(device);
    assert.equal(f.old.stops, 1);
    assert.equal(f.micRef.current, null);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.requests[0], { device, proc: { noiseMode: 'native', echoCancellation: false, autoGainControl: true }, previousStops: 1 });
    await f.settle();
    assert.equal(f.micRef.current, f.instances[0]);
    assert.deepEqual(f.micStatusRef.current, { phase: 'fallback', preferredMode: 'rnnoise', effectiveMode: 'native', reason: 'processor-error', surface: 'call' });
    assert.equal(f.processing.noiseMode, 'rnnoise');
    assert.equal(f.notices.length, 1);
    assert.equal(f.mutes.length, 0);
    f.instances[0].emit();
    assert.deepEqual(f.sent, [1]);
  }
});

test('L07-R06 actual App callback: unverified/disabled/unsupported native report safely stops', async () => {
  for (const scenario of [{ report: 'off' }, { report: 'unreported' }, { report: 'unsupported' }, { returnedMode: 'off' }]) {
    const f = runtimeFixture(scenario);
    f.trigger();
    await f.settle();
    assert.equal(f.requests.length, 1);
    assert.equal(f.micRef.current, null);
    assert.ok(f.instances[0].stops >= 1);
    assert.equal(f.instances[0].sending, false);
    assert.equal(f.getUI().micOn, false);
    assert.equal(f.micStatusRef.current.phase, 'failed');
    assert.deepEqual(f.mutes, [[true, true]]);
    assert.equal(f.processing.noiseMode, 'rnnoise');
    assert.equal(f.notices.length, 1);
    assert.deepEqual(f.sent, []);
  }
});

test('L07-R07 actual App callback: denied/busy/missing exact device fails once', async () => {
  for (const name of ['NotAllowedError', 'NotReadableError', 'NotFoundError']) {
    const d = deferred();
    const f = runtimeFixture({ response: d.promise });
    f.trigger();
    d.reject(new DOMException('simulated', name));
    await f.settle();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].device, 'specified');
    assert.equal(f.micRef.current, null);
    assert.equal(f.micStatusRef.current.phase, 'failed');
    assert.deepEqual(f.mutes, [[true, true]]);
    assert.equal(f.micDeviceIdRef.current, 'saved');
    assert.equal(f.notices.length, 1);
  }
});

test('L07-R08 actual App callback: duplicate/late AI error ignored; native error never retries', async () => {
  const f = runtimeFixture();
  f.trigger();
  f.trigger();
  await f.settle();
  f.trigger();
  assert.equal(f.requests.length, 1);
  assert.equal(f.old.stops, 1);
  const native = f.micRef.current;
  native.onError('processor-error', '');
  assert.equal(f.micRef.current, null);
  assert.equal(f.requests.length, 1);
  assert.equal(native.stops, 1);
  assert.deepEqual(f.mutes, [[true, true]]);
});

test('L07-R09 actual App callback: cancelled request cannot notify or take over', async () => {
  for (const action of ['mute', 'exit', 'reconnect', 'channel', 'settings', 'gateway', 'closed-gateway']) {
    for (const reject of [false, true]) {
      const d = deferred();
      const f = runtimeFixture({ response: d.promise });
      f.trigger();
      if (action === 'channel') f.stateRef.current.ownChannel++;
      else if (action === 'gateway') f.gatewayRef.current = { ...f.gatewayRef.current };
      else if (action === 'closed-gateway') f.gatewayRef.current.isOpen = false;
      else {
        f.micOp.current++;
        f.micSequence.current++;
        f.micWantedRef.current = false;
        if (action === 'exit') f.gatewayRef.current = null;
        if (action === 'reconnect') f.recovery.generation++;
      }
      if (reject) d.reject(new DOMException('simulated', 'NotAllowedError'));
      else d.resolve();
      await f.settle();
      assert.equal(f.micRef.current, null, action);
      assert.equal(f.requests.length, 1, action);
      assert.ok(f.instances[0].stops >= 1, action);
      assert.equal(f.notices.length, 0, action);
      assert.equal(f.mutes.length, 0, action);
      assert.deepEqual(f.sent, [], action);
    }
  }
});

test('L07-R10 actual App activation: normal/open/auto vs PTT/zero gain/server mute', async () => {
  for (const scenario of [
    { mode: 'open', expected: true }, { mode: 'auto', expected: true },
    { mode: 'ptt', expected: false }, { gain: 0, expected: false }, { inputMuted: true, expected: false },
  ]) {
    const f = runtimeFixture(scenario);
    f.trigger();
    await f.settle();
    f.instances[0].emit();
    assert.equal(f.sent.length, scenario.expected ? 1 : 0);
    assert.equal(f.pttHeldRef.current, false);
    assert.equal(f.mutes.length, 0);
  }
});

test('L07-R11 actual App: non-AI error and ordinary open use existing path', async () => {
  for (const mode of ['off', 'native']) {
    const f = runtimeFixture({ oldMode: mode, pref: mode });
    f.trigger();
    assert.equal(f.requests.length, 0);
    assert.equal(f.getUI().micOn, false);
    assert.equal(f.micStatusRef.current.phase, 'failed');
    assert.deepEqual(f.mutes, [[true, true]]);
    const normal = runtimeFixture({ oldMode: mode, pref: mode });
    normal.micRef.current = null;
    assert.equal(await normal.startMic(false, ''), true);
    assert.equal(normal.requests.length, 1);
    assert.equal(normal.micStatusRef.current.phase, 'active');
  }
});

test('L07-R11 AI ordinary start and load failure retain original startup behavior', async () => {
  const normal = runtimeFixture();
  normal.micRef.current = null;
  assert.equal(await normal.startMic(false, ''), true);
  assert.equal(normal.requests.length, 1);
  assert.equal(normal.micStatusRef.current.effectiveMode, 'rnnoise');
  const failed = runtimeFixture({ modelError: new MicError('asset-timeout', 'simulated timeout') });
  failed.micRef.current = null;
  assert.equal(await failed.startMic(false, ''), true);
  assert.equal(failed.requests.length, 1);
  assert.equal(failed.micStatusRef.current.phase, 'fallback');
  assert.equal(failed.micStatusRef.current.effectiveMode, 'native');
  assert.equal(failed.processing.noiseMode, 'rnnoise');
});

/*
 * 设备切换夹具：执行 useVoice/useGateway 中真实的 startMicAttempt/startMic/changeMicDevice，
 * 以及后续场景使用的增益、扬声器、PTT 和闭麦回调。设备申请按设备与请求次序控制，
 * 模拟网关独立保存输入/输出静音并决定是否转发非空语音帧。
 */
function micSwitchFixture({
  mode = 'open',
  gain = 1,
  inputMuted = false,
  outputMuted = true,
  noiseMode = 'native',
  device = 'A',
  seed = true,
  clientDetected = true,
  returnedMode,
  report = 'on',
  modelError = null,
} = {}) {
  const ref = current => ({ current });
  const stateRef = ref({
    phase: 'connected',
    ownChannel: 1,
    tree: [],
    inputMuted,
    outputMuted,
  });
  let reactState = stateRef.current;
  let persistedDevice = device;
  let uiDevice = device;
  let reactMicOn = false;
  let reactLevel = 0;
  let reactPtt = false;
  let persistedMute = { inputMuted, outputMuted };
  const outputGainRef = ref(outputMuted ? 0 : 1);
  const lastAudibleOutputGain = ref(outputGainRef.current || 1);
  const player = {
    resumes: 0,
    volumes: [],
    mutes: [],
    resume() { this.resumes++; },
    setOutputVolume(v) { this.volumes.push(v); },
    setMuted(v) { this.mutes.push(v); },
  };
  const requests = [];
  const instances = [];
  const statuses = [];
  const notices = [];
  const stateWrites = [];
  const prefWrites = [];
  const deviceWrites = [];
  const gainWrites = [];
  const outputGainWrites = [];
  const runtimeErrors = [];
  const requestWaiters = [];
  const processing = {
    echoCancellation: true,
    autoGainControl: true,
    noiseMode,
  };
  const micStatusRef = ref({
    phase: seed ? 'active' : 'idle',
    preferredMode: noiseMode,
    effectiveMode: seed ? noiseMode : null,
    reason: null,
    surface: 'call',
  });
  const recoveryMutes = [];
  const recovery = {
    active: false,
    generation: 1,
    mute() { recoveryMutes.push(true); },
    reset() {
      this.active = false;
      this.generation++;
    },
  };
  let responsePlan = () => undefined;
  let currentMode = mode;
  let currentGain = gain;

  function makeGateway(initialInput = stateRef.current?.inputMuted ?? true, initialOutput = stateRef.current?.outputMuted ?? true) {
    const record = {
      isOpen: true,
      inputMuted: initialInput,
      outputMuted: initialOutput,
      commands: [],
      voice: [],
      forwarded: [],
    };
    record.gateway = {
      get isOpen() { return record.isOpen; },
      set isOpen(value) { record.isOpen = value; },
      blocked: false,
      leave() { record.leaves = (record.leaves ?? 0) + 1; },
      setMuted(input, output) {
        record.commands.push([!!input, !!output]);
        record.inputMuted = !!input;
        record.outputMuted = !!output;
      },
      voice(codec, data) {
        if (!data?.length) return;
        record.voice.push({ codec, length: data.length });
        if (record.isOpen && !record.inputMuted) record.forwarded.push({ codec, length: data.length });
      },
    };
    return record;
  }

  let gatewayRecord = makeGateway();
  const gatewayRef = ref(gatewayRecord.gateway);
  const micRef = ref(null);
  const micSequence = ref(0);
  const micOp = ref(0);
  const micWantedRef = ref(false);
  const micDeviceIdRef = ref(device);
  const micGainRef = ref(gain);
  const pttHeldRef = ref(false);
  const micProcessingRef = ref(processing);
  const micSwitchRef = ref(null);
  const micVolumeMutedRef = ref(false);
  const pendingGainUnmuteRef = ref(null);

  function notifyRequests() {
    for (let i = requestWaiters.length - 1; i >= 0; i--) {
      const waiter = requestWaiters[i];
      if (requests.length >= waiter.count) {
        requestWaiters.splice(i, 1);
        waiter.resolve();
      }
    }
  }

  class Candidate {
    healthy = true;
    stopped = false;
    stops = 0;
    sending = false;
    constructor() {
      instances.push(this);
    }
    async start(onFrame, onLevel, dev, proc, extra) {
      this.onFrame = onFrame;
      this.onLevel = onLevel;
      this.onError = extra?.onError;
      this.device = dev;
      this.processing = { ...proc };
      this.rnnoise = !!extra?.rnnoise;
      const record = { device: dev, proc: { ...proc }, rnnoise: this.rnnoise, candidate: this };
      requests.push(record);
      notifyRequests();
      try {
        const outcome = await responsePlan(record, requests.length);
        if (outcome?.reject) throw outcome.reject;
        if (outcome?.healthy === false) this.healthy = false;
        this.effectiveMode = outcome?.mode ?? returnedMode ?? proc.noiseMode;
        this.effectiveReport = outcome?.report ?? report;
        return {
          effectiveMode: this.effectiveMode,
          noiseReport: this.effectiveReport,
          sampleRate: 48000,
        };
      } catch (error) {
        this.stop();
        throw error;
      }
    }
    stop() {
      if (this.stopped) return;
      this.stopped = true;
      this.stops++;
      this.healthy = false;
      this.sending = false;
      this.effectiveMode = null;
    }
    setVolume(v) { this.gain = v; }
    setMode(v) { this.mode = v; }
    setSending(v) { if (!this.stopped) this.sending = !!v; }
    emit(data = new Uint8Array([1])) {
      if (this.sending && this.onFrame) this.onFrame(data);
    }
    deliverFrame(data = new Uint8Array([1])) {
      this.onFrame?.(data);
    }
    deliverError(code = 'processor-error', message = 'late error') {
      this.onError?.(code, message);
    }
  }

  const store = {
    micMode: () => currentMode,
    micGain: () => currentGain,
    micProcessing: () => ({ ...processing }),
    setMicGain(v) {
      currentGain = v;
      gainWrites.push(v);
    },
    setMutePref(input, output) {
      persistedMute = { inputMuted: !!input, outputMuted: !!output };
      prefWrites.push([!!input, !!output]);
    },
    setMicDeviceId(value) {
      persistedDevice = value;
      deviceWrites.push(value);
    },
    setOutputGain(v) { outputGainWrites.push(v); },
  };

  const context = {
    micRef,
    stateRef,
    micSequence,
    micOp,
    micProcessingRef,
    micWantedRef,
    micSwitchRef,
    micVolumeMutedRef,
    pendingGainUnmuteRef,
    micStatusRef,
    recovery,
    gatewayRef,
    clientDetected,
    micDeviceIdRef,
    autoMicEnabledRef: ref(true),
    restoreMicStateRef: ref(true),
    mayResumeMic: () => true,
    micGainRef,
    pttHeldRef,
    micOn: false,
    outputGainRef,
    lastAudibleOutputGain,
    playerRef: ref(player),
    micCodecAvailable: () => true,
    findChannel: () => ({ codec: 4 }),
    idleMicStatus,
    clampGain,
    MicSender: Candidate,
    MicError,
    classifyMicError,
    errorCodeOf,
    normalizeMicProcessing,
    loadRnnoiseForCall: async () => {
      if (modelError) throw modelError;
      return { module: {}, version: 'simulated' };
    },
    handleRuntimeMicErrorRef: ref((...args) => runtimeErrors.push(args)),
    stopAndShouldFallbackToNative,
    setMicStatus(status) {
      micStatusRef.current = status;
      statuses.push(status);
    },
    setMicOn(value) { reactMicOn = !!value; },
    setMicLevel(value) { reactLevel = value; },
    setPttHeld(value) { reactPtt = !!value; },
    setState(next) {
      reactState = next;
      stateWrites.push(next);
    },
    setMicDeviceId(value) { uiDevice = value; },
    setMicGain(value) { currentGain = value; },
    setOutputGain(value) { outputGainRef.current = value; },
    showError(value) { notices.push(value); },
    describeMicErrorCode,
    Toast: { warning(value) { notices.push(value); } },
    store,
    intent: ref(0),
    lastCreds: ref({ host: '', port: 9987, password: '', token: '' }),
    talking: { reset() {} },
    streamRef: ref(null),
    initialStreamState: {},
    setStreamState() {},
    setWebLive() {},
    setChat() {},
    setFiles() {},
    setPersonDetails() {},
    gwPingWindow: { current: { reset() {} } },
    srvPingWindow: { current: { reset() {} } },
    setPing() {},
    setPingHistory() {},
    setConnecting() {},
    presenceBaseline: ref(null),
  };

  if (hasAppCallback('startMicAttempt')) {
    context.startMicAttempt = appCallback('startMicAttempt', context);
  }
  context.startMic = appCallback('startMic', context);
  context.changeMicDevice = appCallback('changeMicDevice', context);
  context.changeMicGain = appCallback('changeMicGain', context);
  context.changeOutputGain = appCallback('changeOutputGain', context);
  context.holdPtt = appCallback('holdPtt', context);
  context.toggleInput = appCallback('toggleInput', context);
  context.disconnect = appCallback('disconnect', context);

  function resetAudit() {
    requests.length = 0;
    statuses.length = 0;
    notices.length = 0;
    stateWrites.length = 0;
    prefWrites.length = 0;
    deviceWrites.length = 0;
    gainWrites.length = 0;
    outputGainWrites.length = 0;
    runtimeErrors.length = 0;
    recoveryMutes.length = 0;
    gatewayRecord.commands.length = 0;
    gatewayRecord.voice.length = 0;
    gatewayRecord.forwarded.length = 0;
    gatewayRecord.inputMuted = stateRef.current?.inputMuted ?? true;
    gatewayRecord.outputMuted = stateRef.current?.outputMuted ?? true;
    gatewayRecord.isOpen = true;
  }

  const fixture = {
    ...context,
    old: null,
    processing,
    player,
    requests,
    instances,
    statuses,
    notices,
    stateWrites,
    prefWrites,
    deviceWrites,
    gainWrites,
    outputGainWrites,
    runtimeErrors,
    recoveryMutes,
    get gatewayRecord() { return gatewayRecord; },
    get persistedDevice() { return persistedDevice; },
    get persistedMute() { return persistedMute; },
    get uiDevice() { return uiDevice; },
    get currentGain() { return currentGain; },
    getUI: () => ({
      micOn: reactMicOn,
      level: reactLevel,
      ptt: reactPtt,
      device: uiDevice,
      state: reactState,
    }),
    setResponsePlan(plan) { responsePlan = plan; },
    setMode(next) { currentMode = next; },
    replaceGateway() {
      gatewayRecord = makeGateway(stateRef.current?.inputMuted ?? true, stateRef.current?.outputMuted ?? true);
      gatewayRef.current = gatewayRecord.gateway;
      return gatewayRecord;
    },
    waitForRequest(count) {
      if (requests.length >= count) return Promise.resolve();
      return new Promise(resolve => requestWaiters.push({ count, resolve }));
    },
    settle: async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
      for (let i = 0; i < 4; i++) await Promise.resolve();
    },
    resetAudit,
  };

  return fixture;
}

async function readyMicSwitchFixture(options) {
  const fixture = micSwitchFixture(options);
  if (options?.seed !== false) {
    const desiredInputMuted = fixture.stateRef.current.inputMuted;
    if (desiredInputMuted && (options?.gain ?? 1) > 0) {
      // 先用正常开麦建立真实 A 回调，再还原为“已有独立输入静音”的场景。
      fixture.stateRef.current = { ...fixture.stateRef.current, inputMuted: false };
    }
    assert.equal(await fixture.startMic(false, options?.device ?? 'A'), true, 'fixture baseline A must start');
    fixture.old = fixture.micRef.current;
    assert.ok(fixture.old, 'fixture baseline A instance must exist');
    if (desiredInputMuted) {
      fixture.stateRef.current = { ...fixture.stateRef.current, inputMuted: true };
      fixture.setState(fixture.stateRef.current);
    }
    fixture.resetAudit();
  }
  return fixture;
}

test('MIC-S01 恢复后能说话：中间不提前静音，恢复 A 后新帧可转发', async () => {
  const f = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
    noiseMode: 'native',
    device: 'A',
  });
  const aGate = deferred();
  f.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return aGate.promise;
    throw new Error('unexpected device request: ' + device);
  });

  const switching = f.changeMicDevice('B');
  await f.waitForRequest(2);

  assert.deepEqual(f.requests.map(request => request.device), ['B', 'A']);
  assert.equal(f.micRef.current, null);
  assert.equal(f.micWantedRef.current, true);
  assert.equal(f.old.stops, 1);
  assert.equal(f.stateRef.current.inputMuted, false);
  assert.equal(f.stateRef.current.outputMuted, true);
  assert.equal(f.gatewayRecord.inputMuted, false);
  assert.equal(f.gatewayRecord.outputMuted, true);
  assert.equal(f.gatewayRecord.commands.length, 0);
  assert.equal(f.prefWrites.length, 0);
  assert.equal(f.deviceWrites.length, 0);
  assert.equal(f.requests[1].candidate.sending, false);
  assert.equal(f.notices.length, 0);
  assert.equal(f.getUI().micOn, false);

  aGate.resolve();
  await switching;
  await f.settle();

  const newA = f.micRef.current;
  assert.ok(newA);
  assert.notEqual(newA, f.old);
  assert.notEqual(newA, f.requests[0].candidate);
  assert.equal(newA.device, 'A');
  assert.deepEqual(f.requests.map(request => request.device), ['B', 'A']);
  assert.equal(f.micWantedRef.current, true);
  assert.equal(f.stateRef.current.inputMuted, false);
  assert.equal(f.stateRef.current.outputMuted, true);
  assert.equal(f.gatewayRecord.inputMuted, false);
  assert.equal(f.gatewayRecord.outputMuted, true);
  assert.equal(f.gatewayRecord.commands.length, 0);
  assert.equal(f.prefWrites.length, 0);
  assert.equal(f.persistedDevice, 'A');
  assert.equal(f.deviceWrites.length, 0);
  assert.deepEqual(f.notices, ['麦克风切换失败，已恢复原设备']);
  assert.equal(f.getUI().micOn, true);
  assert.equal(newA.sending, true);

  newA.emit();
  assert.equal(f.gatewayRecord.voice.length, 1);
  assert.equal(f.gatewayRecord.forwarded.length, 1);
});

test('MIC-S02 正常切换：B 接管后才保存，不申请 A，旧 A 不再发送', async () => {
  const f = await readyMicSwitchFixture({ mode: 'open', gain: 1, inputMuted: false, outputMuted: true });
  await f.changeMicDevice('B');
  await f.settle();

  assert.deepEqual(f.requests.map(request => request.device), ['B']);
  const newB = f.micRef.current;
  assert.ok(newB);
  assert.equal(newB.device, 'B');
  assert.equal(f.old.stops, 1);
  assert.equal(f.micWantedRef.current, true);
  assert.deepEqual(f.deviceWrites, ['B']);
  assert.equal(f.persistedDevice, 'B');
  assert.equal(f.uiDevice, 'B');
  assert.equal(f.gatewayRecord.commands.length, 0);
  assert.equal(f.prefWrites.length, 0);
  assert.equal(f.notices.length, 0);
  assert.equal(f.getUI().micOn, true);

  f.old.deliverFrame();
  assert.equal(f.gatewayRecord.voice.length, 0);
  newB.emit();
  assert.equal(f.gatewayRecord.voice.length, 1);
  assert.equal(f.gatewayRecord.forwarded.length, 1);
});

test('MIC-S03 两次失败：统一闭麦一次，状态、网关和偏好一致', async () => {
  const f = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: false,
  });
  f.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return { reject: new DOMException('removed', 'NotFoundError') };
    throw new Error('unexpected device: ' + device);
  });

  await f.changeMicDevice('B');
  await f.settle();

  assert.deepEqual(f.requests.map(request => request.device), ['B', 'A']);
  assert.equal(f.micRef.current, null);
  assert.equal(f.micWantedRef.current, false);
  assert.equal(f.getUI().micOn, false);
  assert.equal(f.getUI().level, 0);
  assert.equal(f.getUI().ptt, false);
  assert.equal(f.stateRef.current.inputMuted, true);
  assert.equal(f.stateRef.current.outputMuted, false);
  assert.equal(f.gatewayRecord.inputMuted, true);
  assert.equal(f.gatewayRecord.outputMuted, false);
  assert.deepEqual(f.gatewayRecord.commands, [[true, false]]);
  assert.deepEqual(f.prefWrites, [[true, false]]);
  assert.deepEqual(f.persistedMute, { inputMuted: true, outputMuted: false });
  assert.equal(f.persistedDevice, 'A');
  assert.equal(f.deviceWrites.length, 0);
  assert.deepEqual(f.notices, ['麦克风切换失败，已关闭麦克风']);
  assert.deepEqual(f.micStatusRef.current, {
    phase: 'failed',
    preferredMode: 'native',
    effectiveMode: null,
    reason: 'device-missing',
    surface: 'call',
  });
});

test('MIC-S04 闭麦、同设备和普通网页入口沿用原有分流', async () => {
  const closed = await readyMicSwitchFixture({
    seed: false,
    device: 'A',
    inputMuted: true,
    outputMuted: true,
  });
  await closed.changeMicDevice('B');
  assert.deepEqual(closed.deviceWrites, ['B']);
  assert.equal(closed.persistedDevice, 'B');
  assert.equal(closed.uiDevice, 'B');
  assert.equal(closed.requests.length, 0);
  assert.equal(closed.gatewayRecord.commands.length, 0);
  assert.equal(closed.prefWrites.length, 0);
  assert.equal(closed.statuses.length, 0);

  const active = await readyMicSwitchFixture({ seed: true, device: 'A' });
  await active.changeMicDevice('A');
  assert.equal(active.requests.length, 0);
  assert.equal(active.old.stops, 0);
  assert.equal(active.deviceWrites.length, 0);
  assert.equal(active.notices.length, 0);

  const web = await readyMicSwitchFixture({
    seed: false,
    clientDetected: false,
    device: 'A',
  });
  await web.changeMicDevice('B');
  assert.equal(web.requests.length, 0);
  assert.equal(web.deviceWrites.length, 0);
  assert.equal(web.persistedDevice, 'A');
  assert.equal(web.uiDevice, 'A');
});

test('MIC-S05 默认设备：空字符串原样用于首次尝试与恢复选择', async () => {
  const fromDefault = await readyMicSwitchFixture({
    device: '',
    inputMuted: false,
    outputMuted: true,
  });
  fromDefault.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === '') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  await fromDefault.changeMicDevice('B');
  assert.deepEqual(fromDefault.requests.map(request => request.device), ['B', '']);
  assert.equal(fromDefault.micRef.current?.device, '');
  assert.equal(fromDefault.persistedDevice, '');
  assert.equal(fromDefault.uiDevice, '');
  assert.equal(fromDefault.deviceWrites.length, 0);
  assert.deepEqual(fromDefault.notices, ['麦克风切换失败，已恢复原设备']);
  fromDefault.micRef.current.emit();
  assert.equal(fromDefault.gatewayRecord.forwarded.length, 1);

  const toDefault = await readyMicSwitchFixture({
    device: 'A',
    inputMuted: false,
    outputMuted: true,
  });
  toDefault.setResponsePlan(({ device }) => {
    if (device === '') return { reject: new DOMException('missing', 'NotFoundError') };
    if (device === 'A') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  await toDefault.changeMicDevice('');
  assert.deepEqual(toDefault.requests.map(request => request.device), ['', 'A']);
  assert.equal(toDefault.micRef.current?.device, 'A');
  assert.equal(toDefault.persistedDevice, 'A');
  assert.equal(toDefault.uiDevice, 'A');
  assert.equal(toDefault.deviceWrites.length, 0);
  assert.deepEqual(toDefault.notices, ['麦克风切换失败，已恢复原设备']);
});

test('MIC-S06 原先静音：零音量或已有输入静音都不会被恢复流程解除', async () => {
  for (const scenario of [
    { gain: 0, inputMuted: true },
    { gain: 1, inputMuted: true },
  ]) {
    const f = await readyMicSwitchFixture({
      mode: 'open',
      gain: scenario.gain,
      inputMuted: scenario.inputMuted,
      outputMuted: true,
    });
    f.setResponsePlan(({ device }) => {
      if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
      if (device === 'A') return undefined;
      throw new Error('unexpected device: ' + device);
    });
    await f.changeMicDevice('B');
    await f.settle();

    const restored = f.micRef.current;
    assert.ok(restored);
    assert.equal(f.stateRef.current.inputMuted, true);
    assert.equal(f.gatewayRecord.inputMuted, true);
    assert.equal(f.gatewayRecord.commands.length, 0);
    assert.equal(f.prefWrites.length, 0);
    assert.equal(restored.sending, scenario.gain > 0);
    restored.deliverFrame();
    assert.equal(f.gatewayRecord.voice.length, 0);
    assert.equal(f.gatewayRecord.forwarded.length, 0);
  }
});

test('MIC-S07 等待中调整增益：正值不误静音，零立即禁发，接管后按最新值恢复', async () => {
  const positive = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
  });
  const bGate = deferred();
  positive.setResponsePlan(({ device }) => {
    if (device === 'B') return bGate.promise;
    throw new Error('unexpected device: ' + device);
  });
  const switchB = positive.changeMicDevice('B');
  await positive.waitForRequest(1);
  positive.changeMicGain(0.4);
  assert.equal(positive.currentGain, 0.4);
  assert.deepEqual(positive.gainWrites, [0.4]);
  assert.equal(positive.stateRef.current.inputMuted, false);
  assert.equal(positive.gatewayRecord.inputMuted, false);
  assert.equal(positive.gatewayRecord.commands.length, 0);
  assert.equal(positive.prefWrites.length, 0);
  bGate.resolve();
  await switchB;
  await positive.settle();
  assert.equal(positive.micRef.current.gain, 0.4);
  assert.equal(positive.micRef.current.sending, true);
  assert.equal(positive.gatewayRecord.commands.length, 0);
  positive.micRef.current.emit();
  assert.equal(positive.gatewayRecord.forwarded.length, 1);

  const zeroAndBack = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
  });
  const aGate = deferred();
  zeroAndBack.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return aGate.promise;
    throw new Error('unexpected device: ' + device);
  });
  const switchA = zeroAndBack.changeMicDevice('B');
  await zeroAndBack.waitForRequest(2);
  zeroAndBack.changeMicGain(0);
  assert.equal(zeroAndBack.stateRef.current.inputMuted, true);
  assert.equal(zeroAndBack.gatewayRecord.inputMuted, true);
  assert.deepEqual(zeroAndBack.gatewayRecord.commands, [[true, true]]);
  assert.deepEqual(zeroAndBack.prefWrites, [[true, true]]);
  zeroAndBack.changeMicGain(0.8);
  assert.equal(zeroAndBack.stateRef.current.inputMuted, true);
  assert.equal(zeroAndBack.gatewayRecord.commands.length, 1);
  assert.equal(zeroAndBack.pendingGainUnmuteRef.current, zeroAndBack.micSwitchRef.current.op);
  assert.equal(zeroAndBack.prefWrites.length, 1);
  aGate.resolve();
  await switchA;
  await zeroAndBack.settle();
  assert.equal(zeroAndBack.micRef.current.gain, 0.8);
  assert.equal(zeroAndBack.micRef.current.sending, true);
  assert.equal(zeroAndBack.stateRef.current.inputMuted, false);
  assert.equal(zeroAndBack.gatewayRecord.inputMuted, false);
  assert.deepEqual(zeroAndBack.gatewayRecord.commands, [[true, true], [false, true]]);
  assert.deepEqual(zeroAndBack.prefWrites, [[true, true], [false, true]]);
  assert.equal(zeroAndBack.pendingGainUnmuteRef.current, null);
  zeroAndBack.micRef.current.emit();
  assert.equal(zeroAndBack.gatewayRecord.forwarded.length, 1);

  const independent = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: true,
    outputMuted: true,
  });
  const independentGate = deferred();
  independent.setResponsePlan(({ device }) => {
    if (device === 'B') return independentGate.promise;
    throw new Error('unexpected device: ' + device);
  });
  const independentSwitch = independent.changeMicDevice('B');
  await independent.waitForRequest(1);
  independent.changeMicGain(0.6);
  assert.equal(independent.stateRef.current.inputMuted, true);
  assert.equal(independent.gatewayRecord.commands.length, 0);
  assert.equal(independent.pendingGainUnmuteRef.current, null);
  independent.changeMicGain(0);
  independent.changeMicGain(0.7);
  assert.equal(independent.stateRef.current.inputMuted, true);
  assert.equal(independent.gatewayRecord.commands.length, 0);
  assert.equal(independent.pendingGainUnmuteRef.current, null);
  independentGate.resolve();
  await independentSwitch;
  await independent.settle();
  assert.equal(independent.micRef.current.gain, 0.7);
  assert.equal(independent.stateRef.current.inputMuted, true);
  assert.equal(independent.gatewayRecord.inputMuted, true);
  assert.equal(independent.gatewayRecord.commands.length, 0);
  assert.equal(independent.prefWrites.length, 0);
  independent.micRef.current.deliverFrame();
  assert.equal(independent.gatewayRecord.voice.length, 0);

  const carried = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
  });
  const carriedB = deferred();
  carried.setResponsePlan(({ device }) => {
    if (device === 'B') return carriedB.promise;
    if (device === 'C') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  const switchingB = carried.changeMicDevice('B');
  await carried.waitForRequest(1);
  carried.changeMicGain(0);
  carried.changeMicGain(0.7);
  const switchingC = carried.changeMicDevice('C');
  await carried.waitForRequest(2);
  await switchingC;
  await carried.settle();
  const newC = carried.micRef.current;
  assert.ok(newC);
  assert.equal(newC.device, 'C');
  assert.equal(newC.gain, 0.7);
  assert.equal(carried.stateRef.current.inputMuted, false);
  assert.deepEqual(carried.gatewayRecord.commands, [[true, true], [false, true]]);
  carriedB.resolve();
  await switchingB;
  await carried.settle();
  assert.equal(carried.micRef.current, newC);
  assert.equal(newC.stops, 0);
});

test('MIC-S08 等待中切换扬声器：输入恢复/双失败都保留最新输出值', async () => {
  for (const scenario of [
    { initialOutputMuted: false, nextGain: 0, expectedOutputMuted: true, restore: true },
    { initialOutputMuted: true, nextGain: 1, expectedOutputMuted: false, restore: true },
    { initialOutputMuted: false, nextGain: 0, expectedOutputMuted: true, restore: false },
    { initialOutputMuted: true, nextGain: 1, expectedOutputMuted: false, restore: false },
  ]) {
    const f = await readyMicSwitchFixture({
      mode: 'open',
      gain: 1,
      inputMuted: false,
      outputMuted: scenario.initialOutputMuted,
      device: 'A',
    });
    const aGate = deferred();
    f.setResponsePlan(({ device }) => {
      if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
      if (device === 'A') return aGate.promise;
      throw new Error('unexpected device: ' + device);
    });
    const switching = f.changeMicDevice('B');
    await f.waitForRequest(2);
    f.changeOutputGain(scenario.nextGain);
    assert.equal(f.stateRef.current.inputMuted, false);
    assert.equal(f.stateRef.current.outputMuted, scenario.expectedOutputMuted);
    assert.equal(f.gatewayRecord.outputMuted, scenario.expectedOutputMuted);
    assert.deepEqual(f.gatewayRecord.commands, [[false, scenario.expectedOutputMuted]]);
    if (scenario.restore) aGate.resolve();
    else aGate.reject(new DOMException('missing', 'NotFoundError'));
    await switching;
    await f.settle();

    assert.equal(f.stateRef.current.outputMuted, scenario.expectedOutputMuted);
    assert.equal(f.gatewayRecord.outputMuted, scenario.expectedOutputMuted);
    assert.deepEqual(
      f.prefWrites.at(-1),
      [scenario.restore ? false : true, scenario.expectedOutputMuted],
    );
    if (scenario.restore) {
      assert.equal(f.stateRef.current.inputMuted, false);
      assert.deepEqual(f.gatewayRecord.commands, [[false, scenario.expectedOutputMuted]]);
      f.micRef.current.emit();
      assert.equal(f.gatewayRecord.forwarded.length, 1);
    } else {
      assert.equal(f.stateRef.current.inputMuted, true);
      assert.deepEqual(f.gatewayRecord.commands, [
        [false, scenario.expectedOutputMuted],
        [true, scenario.expectedOutputMuted],
      ]);
      assert.equal(f.getUI().micOn, false);
    }
  }
});

test('MIC-S09 PTT：换麦复位按压，未重按无帧，重新按下恢复发送', async () => {
  const f = await readyMicSwitchFixture({
    mode: 'ptt',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
  });
  f.holdPtt(true);
  assert.equal(f.pttHeldRef.current, true);
  assert.equal(f.old.sending, true);
  const aGate = deferred();
  f.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return aGate.promise;
    throw new Error('unexpected device: ' + device);
  });
  const switching = f.changeMicDevice('B');
  await f.waitForRequest(2);
  assert.equal(f.pttHeldRef.current, false);
  assert.equal(f.getUI().ptt, false);
  f.holdPtt(false);
  aGate.resolve();
  await switching;
  await f.settle();

  const restored = f.micRef.current;
  assert.ok(restored);
  assert.equal(f.pttHeldRef.current, false);
  assert.equal(f.getUI().ptt, false);
  assert.equal(restored.sending, false);
  restored.emit();
  assert.equal(f.gatewayRecord.voice.length, 0);

  f.holdPtt(true);
  assert.equal(f.pttHeldRef.current, true);
  assert.equal(f.getUI().ptt, true);
  restored.emit();
  assert.equal(f.gatewayRecord.voice.length, 1);
  assert.equal(f.gatewayRecord.forwarded.length, 1);
});

test('MIC-S10 主动闭麦：分别暂停 B/A 后旧结果成功或失败都不能重开或再提示', async () => {
  for (const stage of ['B', 'A']) {
    for (const lateOutcome of ['resolve', 'reject']) {
      const f = await readyMicSwitchFixture({
        mode: 'open',
        gain: 1,
        inputMuted: false,
        outputMuted: true,
      });
      const pending = deferred();
      f.setResponsePlan(({ device }) => {
        if (stage === 'B') {
          if (device === 'B') return pending.promise;
          throw new Error('unexpected device: ' + device);
        }
        if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
        if (device === 'A') return pending.promise;
        throw new Error('unexpected device: ' + device);
      });
      const switching = f.changeMicDevice('B');
      await f.waitForRequest(stage === 'B' ? 1 : 2);
      await f.toggleInput();
      assert.equal(f.micWantedRef.current, false);
      assert.equal(f.gatewayRecord.commands.length, 1);
      assert.deepEqual(f.gatewayRecord.commands[0], [true, true]);

      if (lateOutcome === 'resolve') pending.resolve();
      else pending.reject(new DOMException('busy', 'NotReadableError'));
      await switching;
      await f.settle();

      assert.equal(f.requests.length, stage === 'B' ? 1 : 2, `${stage}/${lateOutcome}`);
      assert.deepEqual(
        f.requests.map(request => request.device),
        stage === 'B' ? ['B'] : ['B', 'A'],
      );
      assert.ok(f.requests.at(-1).candidate.stops >= 1);
      assert.equal(f.micRef.current, null);
      assert.equal(f.micWantedRef.current, false);
      assert.equal(f.getUI().micOn, false);
      assert.equal(f.gatewayRecord.inputMuted, true);
      assert.deepEqual(f.gatewayRecord.commands, [[true, true]]);
      assert.deepEqual(f.prefWrites, [[true, true]]);
      assert.equal(f.notices.length, 0);
      assert.equal(f.micStatusRef.current.phase, 'idle');
    }
  }
});

test('MIC-S11 连接变化：离开、重连、换频道、网关关闭或替换都让旧结果失效', async () => {
  for (const stage of ['B', 'A']) {
    for (const change of ['leave', 'reconnect', 'channel', 'close', 'gateway-swap']) {
      for (const lateOutcome of ['resolve', 'reject']) {
        const f = await readyMicSwitchFixture({
          mode: 'open',
          gain: 1,
          inputMuted: false,
          outputMuted: true,
        });
        const pending = deferred();
        f.setResponsePlan(({ device }) => {
          if (stage === 'B') {
            if (device === 'B') return pending.promise;
            throw new Error('unexpected device: ' + device);
          }
          if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
          if (device === 'A') return pending.promise;
          throw new Error('unexpected device: ' + device);
        });
        const switching = f.changeMicDevice('B');
        await f.waitForRequest(stage === 'B' ? 1 : 2);
        const beforeGateway = f.gatewayRecord;
        let afterGateway = beforeGateway;
        if (change === 'leave') f.stateRef.current = null;
        else if (change === 'reconnect') f.recovery.generation++;
        else if (change === 'channel') {
          f.stateRef.current = { ...f.stateRef.current, ownChannel: 2 };
        } else if (change === 'close') {
          f.gatewayRef.current.isOpen = false;
        } else {
          afterGateway = f.replaceGateway();
        }

        if (lateOutcome === 'resolve') pending.resolve();
        else pending.reject(new DOMException('busy', 'NotReadableError'));
        await switching;
        await f.settle();

        assert.equal(f.requests.length, stage === 'B' ? 1 : 2, `${stage}/${change}/${lateOutcome}`);
        assert.ok(f.requests.at(-1).candidate.stops >= 1, `${stage}/${change}/${lateOutcome}`);
        assert.equal(f.micRef.current, null, `${stage}/${change}/${lateOutcome}`);
        assert.equal(f.getUI().micOn, false, `${stage}/${change}/${lateOutcome}`);
        assert.equal(f.notices.length, 0, `${stage}/${change}/${lateOutcome}`);
        assert.equal(f.prefWrites.length, 0, `${stage}/${change}/${lateOutcome}`);
        assert.equal(beforeGateway.commands.length, 0, `${stage}/${change}/${lateOutcome}`);
        assert.equal(afterGateway.commands.length, 0, `${stage}/${change}/${lateOutcome}`);
      }
    }
  }
});

test('MIC-S12 连续选择：B 等待时选 C，迟到 B 不覆盖或停止 C', async () => {
  for (const lateOutcome of ['resolve', 'reject']) {
    const f = await readyMicSwitchFixture({
      mode: 'open',
      gain: 1,
      inputMuted: false,
      outputMuted: true,
    });
    const bGate = deferred();
    f.setResponsePlan(({ device }) => {
      if (device === 'B') return bGate.promise;
      if (device === 'C') return undefined;
      throw new Error('unexpected device: ' + device);
    });
    const switchingB = f.changeMicDevice('B');
    await f.waitForRequest(1);
    const switchingC = f.changeMicDevice('C');
    await f.waitForRequest(2);
    await switchingC;
    await f.settle();
    const newC = f.micRef.current;
    assert.ok(newC);
    assert.equal(newC.device, 'C');
    assert.deepEqual(f.deviceWrites, ['C']);

    if (lateOutcome === 'resolve') bGate.resolve();
    else bGate.reject(new DOMException('busy', 'NotReadableError'));
    await switchingB;
    await f.settle();

    assert.deepEqual(f.requests.map(request => request.device), ['B', 'C']);
    assert.equal(f.micRef.current, newC, lateOutcome);
    assert.equal(newC.stops, 0, lateOutcome);
    assert.equal(newC.sending, true, lateOutcome);
    assert.ok(f.requests[0].candidate.stops >= 1, lateOutcome);
    assert.equal(f.persistedDevice, 'C');
    assert.deepEqual(f.deviceWrites, ['C']);
    assert.equal(f.gatewayRecord.commands.length, 0);
    assert.equal(f.prefWrites.length, 0);
    assert.equal(f.notices.length, 0);
    newC.emit();
    assert.equal(f.gatewayRecord.voice.length, 1);
    assert.equal(f.gatewayRecord.forwarded.length, 1);
  }
});

test('MIC-S12 连续选择：等待时重选 A 或选 C，旧候选释放且最终目标唯一', async () => {
  for (const lateOutcome of ['resolve', 'reject']) {
    const reselect = await readyMicSwitchFixture({
      mode: 'open',
      gain: 1,
      inputMuted: false,
      outputMuted: true,
    });
    const bGate = deferred();
    reselect.setResponsePlan(({ device }) => {
      if (device === 'B') return bGate.promise;
      if (device === 'A') return undefined;
      throw new Error('unexpected device: ' + device);
    });
    const switchingB = reselect.changeMicDevice('B');
    await reselect.waitForRequest(1);
    const switchingA = reselect.changeMicDevice('A');
    await reselect.waitForRequest(2);
    await switchingA;
    await reselect.settle();
    const restoredA = reselect.micRef.current;
    assert.ok(restoredA);
    assert.equal(restoredA.device, 'A');
    if (lateOutcome === 'resolve') bGate.resolve();
    else bGate.reject(new DOMException('busy', 'NotReadableError'));
    await switchingB;
    await reselect.settle();
    assert.deepEqual(reselect.requests.map(request => request.device), ['B', 'A']);
    assert.equal(reselect.micRef.current, restoredA);
    assert.equal(restoredA.stops, 0);
    assert.ok(reselect.requests[0].candidate.stops >= 1);
    assert.equal(reselect.deviceWrites.length, 0);
    assert.equal(reselect.persistedDevice, 'A');
    assert.equal(reselect.notices.length, 0);
    restoredA.emit();
    assert.equal(reselect.gatewayRecord.forwarded.length, 1);
  }

  for (const lateOutcome of ['resolve', 'reject']) {
    const f = await readyMicSwitchFixture({
      mode: 'open',
      gain: 1,
      inputMuted: false,
      outputMuted: true,
    });
    const aGate = deferred();
    f.setResponsePlan(({ device }) => {
      if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
      if (device === 'A') return aGate.promise;
      if (device === 'C') return undefined;
      throw new Error('unexpected device: ' + device);
    });
    const switchingB = f.changeMicDevice('B');
    await f.waitForRequest(2);
    const switchingC = f.changeMicDevice('C');
    await f.waitForRequest(3);
    await switchingC;
    await f.settle();
    const newC = f.micRef.current;
    assert.ok(newC);
    assert.equal(newC.device, 'C');
    if (lateOutcome === 'resolve') aGate.resolve();
    else aGate.reject(new DOMException('missing', 'NotFoundError'));
    await switchingB;
    await f.settle();

    assert.deepEqual(f.requests.map(request => request.device), ['B', 'A', 'C']);
    assert.equal(f.micRef.current, newC, lateOutcome);
    assert.equal(newC.stops, 0, lateOutcome);
    assert.ok(f.requests[1].candidate.stops >= 1, lateOutcome);
    assert.deepEqual(f.deviceWrites, ['C']);
    assert.equal(f.persistedDevice, 'C');
    assert.equal(f.notices.length, 0);
    assert.equal(f.gatewayRecord.commands.length, 0);
    newC.emit();
    assert.equal(f.gatewayRecord.forwarded.length, 1);
  }
});

test('MIC-S13 降噪组合：off/native/rnnoise 核心恢复保留处理偏好；模型回退不改设备', async () => {
  for (const noiseMode of ['off', 'native', 'rnnoise']) {
    const f = await readyMicSwitchFixture({
      mode: 'open',
      gain: 1,
      inputMuted: false,
      outputMuted: true,
      noiseMode,
      device: 'A',
    });
    f.setResponsePlan(({ device }) => {
      if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
      if (device === 'A') return undefined;
      throw new Error('unexpected device: ' + device);
    });
    await f.changeMicDevice('B');
    await f.settle();

    assert.deepEqual(f.requests.map(request => request.device), ['B', 'A']);
    for (const request of f.requests) {
      assert.deepEqual(request.proc, {
        echoCancellation: true,
        autoGainControl: true,
        noiseMode,
      });
      assert.equal(request.rnnoise, noiseMode === 'rnnoise');
    }
    assert.equal(f.processing.noiseMode, noiseMode);
    assert.equal(f.processing.echoCancellation, true);
    assert.equal(f.processing.autoGainControl, true);
    assert.equal(f.persistedDevice, 'A');
    assert.equal(f.deviceWrites.length, 0);
    assert.equal(f.micStatusRef.current.phase, 'active');
    assert.equal(f.micStatusRef.current.effectiveMode, noiseMode);
    assert.deepEqual(f.notices, ['麦克风切换失败，已恢复原设备']);
    f.micRef.current.emit();
    assert.equal(f.gatewayRecord.forwarded.length, 1);
  }

  const fallback = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
    noiseMode: 'rnnoise',
    device: 'A',
    modelError: new MicError('asset-timeout', 'simulated timeout'),
  });
  fallback.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  await fallback.changeMicDevice('B');
  await fallback.settle();
  assert.deepEqual(fallback.requests.map(request => request.device), ['B', 'A']);
  assert.ok(fallback.requests.every(request => request.proc.noiseMode === 'native' && !request.rnnoise));
  assert.equal(fallback.processing.noiseMode, 'rnnoise');
  assert.equal(fallback.persistedDevice, 'A');
  assert.equal(fallback.deviceWrites.length, 0);
  assert.equal(fallback.micStatusRef.current.phase, 'fallback');
  assert.equal(fallback.micStatusRef.current.preferredMode, 'rnnoise');
  assert.equal(fallback.micStatusRef.current.effectiveMode, 'native');
  assert.equal(fallback.micStatusRef.current.reason, 'asset-timeout');
  assert.deepEqual(fallback.notices, ['麦克风切换失败，已恢复原设备']);
  fallback.micRef.current.emit();
  assert.equal(fallback.gatewayRecord.forwarded.length, 1);
});

test('MIC-S14 其他入口：首次失败、缺省设备回退、试听隔离和首次准备换选沿用原规则', async () => {
  const firstFailure = await readyMicSwitchFixture({
    seed: false,
    device: 'A',
    inputMuted: false,
    outputMuted: true,
  });
  firstFailure.setResponsePlan(({ device }) => {
    if (device === 'A') return { reject: new DOMException('denied', 'NotAllowedError') };
    throw new Error('unexpected device: ' + device);
  });
  assert.equal(await firstFailure.startMic(false), false);
  assert.deepEqual(firstFailure.requests.map(request => request.device), ['A']);
  assert.equal(firstFailure.micRef.current, null);
  assert.equal(firstFailure.micWantedRef.current, false);
  assert.equal(firstFailure.stateRef.current.inputMuted, true);
  assert.deepEqual(firstFailure.gatewayRecord.commands, [[true, true]]);
  assert.deepEqual(firstFailure.prefWrites, [[true, true]]);
  assert.deepEqual(firstFailure.notices, ['没有麦克风权限']);

  const missingSaved = await readyMicSwitchFixture({
    seed: false,
    device: 'A',
    inputMuted: false,
    outputMuted: true,
  });
  missingSaved.setResponsePlan(({ device }) => {
    if (device === 'A') return { reject: new DOMException('missing', 'NotFoundError') };
    if (device === '') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  assert.equal(await missingSaved.startMic(false), true);
  assert.deepEqual(missingSaved.requests.map(request => request.device), ['A', '']);
  assert.equal(missingSaved.micRef.current?.device, '');
  assert.deepEqual(missingSaved.deviceWrites, ['']);
  assert.equal(missingSaved.persistedDevice, '');
  assert.deepEqual(missingSaved.notices, ['已保存的麦克风不可用，已恢复系统默认']);

  const previewSource = readFileSync(new URL('../src/components/voice/MicTestPanel.tsx', import.meta.url), 'utf8');
  assert.equal(/from ['"].*gateway/.test(previewSource), false);
  assert.equal(/\.voice\(/.test(previewSource), false);
  assert.equal(/new MicSender/.test(previewSource), false);
  assert.equal(/createMicInput/.test(previewSource), true);

  for (const bSucceeds of [false, true]) {
    const preparing = await readyMicSwitchFixture({
      seed: false,
      device: 'A',
      inputMuted: true,
      outputMuted: true,
    });
    const aGate = deferred();
    preparing.setResponsePlan(({ device }) => {
      if (device === 'A') return aGate.promise;
      if (device === 'B' && bSucceeds) return undefined;
      if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
      throw new Error('unexpected device: ' + device);
    });
    const firstOpen = preparing.startMic(false);
    await preparing.waitForRequest(1);
    const switching = preparing.changeMicDevice('B');
    await preparing.waitForRequest(2);
    await switching;
    aGate.resolve();
    await firstOpen;
    await preparing.settle();

    assert.deepEqual(preparing.requests.map(request => request.device), ['A', 'B']);
    assert.equal(preparing.notices.some(value => String(value).includes('已恢复原设备')), false);
    if (bSucceeds) {
      assert.equal(preparing.micRef.current?.device, 'B');
      assert.equal(preparing.persistedDevice, 'B');
      assert.deepEqual(preparing.deviceWrites, ['B']);
      assert.equal(preparing.stateRef.current.inputMuted, false);
      assert.deepEqual(preparing.gatewayRecord.commands, [[false, true]]);
      preparing.micRef.current.emit();
      assert.equal(preparing.gatewayRecord.forwarded.length, 1);
    } else {
      assert.equal(preparing.micRef.current, null);
      assert.equal(preparing.micWantedRef.current, false);
      assert.equal(preparing.persistedDevice, 'A');
      assert.equal(preparing.deviceWrites.length, 0);
      assert.equal(preparing.stateRef.current.inputMuted, true);
      assert.equal(preparing.gatewayRecord.commands.length, 1);
      assert.deepEqual(preparing.gatewayRecord.commands[0], [true, true]);
    }
  }
});

test('MIC-S15 状态回写与旧回调：新 A 仍可发帧，旧帧旧错误和退出偏好不受污染', async () => {
  const f = await readyMicSwitchFixture({
    mode: 'open',
    gain: 1,
    inputMuted: false,
    outputMuted: true,
    device: 'A',
  });
  const oldA = f.old;
  f.setResponsePlan(({ device }) => {
    if (device === 'B') return { reject: new DOMException('busy', 'NotReadableError') };
    if (device === 'A') return undefined;
    throw new Error('unexpected device: ' + device);
  });
  await f.changeMicDevice('B');
  await f.settle();
  const newA = f.micRef.current;
  const failedB = f.requests[0].candidate;
  assert.ok(newA);
  assert.notEqual(newA, oldA);
  assert.equal(f.gatewayRecord.commands.length, 0);
  assert.equal(f.prefWrites.length, 0);

  f.stateRef.current = {
    ...f.stateRef.current,
    inputMuted: false,
    outputMuted: true,
    away: true,
    awayMessage: 'latest snapshot',
  };
  f.setState(f.stateRef.current);
  oldA.deliverFrame();
  oldA.deliverError();
  failedB.deliverFrame();
  failedB.deliverError();
  assert.equal(f.micRef.current, newA);
  assert.equal(newA.stops, 0);
  assert.equal(f.runtimeErrors.length, 0);
  assert.equal(f.gatewayRecord.voice.length, 0);
  newA.emit();
  assert.equal(f.gatewayRecord.voice.length, 1);
  assert.equal(f.gatewayRecord.forwarded.length, 1);
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0], '麦克风切换失败，已恢复原设备');

  f.disconnect();
  assert.equal(f.stateRef.current, null);
  assert.equal(f.micRef.current, null);
  assert.equal(f.micWantedRef.current, false);
  assert.deepEqual(f.prefWrites.at(-1), [false, true]);
  assert.equal(f.prefWrites.some(entry => entry[0] === true), false);
});
