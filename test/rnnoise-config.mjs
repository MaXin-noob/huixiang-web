// node --experimental-strip-types --test test/rnnoise-config.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MIC_PROCESSING,
  buildAudioConstraints,
  classifyMicError,
  normalizeMicProcessing,
  parseStoredMicProcessing,
  probeNoiseReport,
  serializeMicProcessing,
  verifyNativeNoiseOff,
} from '../src/audio/mic-processing.ts';

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
  clear: () => memory.clear(),
};
const { store } = await import('../src/protocol.ts');

test('C01 首次使用、损坏与非法输入回到浏览器降噪默认值', () => {
  for (const raw of [null, '', 'not json', '{', '[]', 'null', '42', '"x"', 'true']) {
    assert.deepEqual(parseStoredMicProcessing(raw), DEFAULT_MIC_PROCESSING);
  }
  assert.deepEqual(DEFAULT_MIC_PROCESSING, {
    echoCancellation: true,
    autoGainControl: true,
    noiseMode: 'native',
  });
  assert.deepEqual(normalizeMicProcessing({}), DEFAULT_MIC_PROCESSING);
  assert.deepEqual(normalizeMicProcessing(undefined), DEFAULT_MIC_PROCESSING);
  assert.deepEqual(normalizeMicProcessing([]), DEFAULT_MIC_PROCESSING);
});

test('C01 旧布尔值迁移并保留 AEC/AGC 的显式关闭', () => {
  assert.deepEqual(
    normalizeMicProcessing({ noiseSuppression: false, echoCancellation: false, autoGainControl: false }),
    { echoCancellation: false, autoGainControl: false, noiseMode: 'off' },
  );
  assert.deepEqual(
    normalizeMicProcessing({ noiseSuppression: true, echoCancellation: false }),
    { echoCancellation: false, autoGainControl: true, noiseMode: 'native' },
  );
  assert.deepEqual(
    normalizeMicProcessing({ echoCancellation: false, autoGainControl: false }),
    { echoCancellation: false, autoGainControl: false, noiseMode: 'native' },
  );
});

test('C01 合法枚举优先于冲突旧字段，非法枚举绝不启用 AI', () => {
  assert.equal(
    normalizeMicProcessing({ noiseMode: 'rnnoise', noiseSuppression: false }).noiseMode,
    'rnnoise',
  );
  assert.equal(
    normalizeMicProcessing({ noiseMode: 'off', noiseSuppression: true }).noiseMode,
    'off',
  );
  for (const bad of ['RNNOISE', 'ai', 1, null, {}, '']) {
    assert.equal(
      normalizeMicProcessing({ noiseMode: bad, noiseSuppression: false }).noiseMode,
      'off',
    );
    assert.equal(
      normalizeMicProcessing({ noiseMode: bad, noiseSuppression: true }).noiseMode,
      'native',
    );
    assert.equal(normalizeMicProcessing({ noiseMode: bad }).noiseMode, 'native');
  }
});

test('C01 序列化写回兼容布尔值，旧版本回滚仍可读取', () => {
  const stored = serializeMicProcessing({
    echoCancellation: true,
    autoGainControl: false,
    noiseMode: 'rnnoise',
  });
  assert.deepEqual(stored, {
    echoCancellation: true,
    autoGainControl: false,
    noiseMode: 'rnnoise',
    noiseSuppression: true,
  });
  assert.deepEqual(normalizeMicProcessing(stored), {
    echoCancellation: true,
    autoGainControl: false,
    noiseMode: 'rnnoise',
  });
  const off = serializeMicProcessing({ ...DEFAULT_MIC_PROCESSING, noiseMode: 'off' });
  assert.equal(off.noiseSuppression, false);
  assert.deepEqual(normalizeMicProcessing({ noiseSuppression: off.noiseSuppression }), {
    ...DEFAULT_MIC_PROCESSING,
    noiseMode: 'off',
  });
});

test('C01 store 迁移、手动选择 AI 后重载与存储失败保留内存值', () => {
  memory.clear();
  assert.deepEqual(store.micProcessing(), DEFAULT_MIC_PROCESSING);
  memory.set('huixiang.micProcessing', JSON.stringify({ noiseSuppression: false }));
  assert.equal(store.micProcessing().noiseMode, 'off');
  const chosen = { echoCancellation: false, autoGainControl: true, noiseMode: 'rnnoise' };
  assert.equal(store.setMicProcessing(chosen), true);
  const raw = JSON.parse(memory.get('huixiang.micProcessing'));
  assert.equal(raw.noiseMode, 'rnnoise');
  assert.equal(raw.noiseSuppression, true);
  assert.deepEqual(store.micProcessing(), chosen);

  const originalSet = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error('quota');
  };
  assert.equal(store.setMicProcessing({ ...chosen, noiseMode: 'off' }), false);
  globalThis.localStorage.setItem = originalSet;
  assert.equal(store.micProcessing().noiseMode, 'rnnoise');
});

test('C02 三种模式 × AEC/AGC × 设备共 24 种约束快照', () => {
  const modes = ['off', 'native', 'rnnoise'];
  for (const mode of modes) {
    for (const echoCancellation of [true, false]) {
      for (const autoGainControl of [true, false]) {
        for (const deviceId of ['', 'mic-42']) {
          const c = buildAudioConstraints(mode, { echoCancellation, autoGainControl }, deviceId);
          assert.equal(c.channelCount, 1);
          assert.equal(c.echoCancellation, echoCancellation);
          assert.equal(c.autoGainControl, autoGainControl);
          if (mode === 'rnnoise') {
            assert.deepEqual(c.noiseSuppression, { exact: false });
          } else if (mode === 'native') {
            assert.equal(c.noiseSuppression, true);
          } else {
            assert.equal(c.noiseSuppression, false);
          }
          if (deviceId) assert.deepEqual(c.deviceId, { exact: deviceId });
          else assert.equal('deviceId' in c, false);
        }
      }
    }
  }
});

test('C03 浏览器报告抑噪 on/off/缺失/不支持与异常读取', () => {
  const track = (supported, settings, throwSettings = false) => ({
    getSupportedConstraints: () => supported,
    getSettings: () => {
      if (throwSettings) throw new Error('not readable');
      return settings;
    },
  });
  assert.equal(probeNoiseReport(track({ noiseSuppression: true }, { noiseSuppression: true })), 'on');
  assert.equal(probeNoiseReport(track({ noiseSuppression: true }, { noiseSuppression: false })), 'off');
  assert.equal(probeNoiseReport(track({ noiseSuppression: true }, {})), 'unreported');
  assert.equal(probeNoiseReport(track({ noiseSuppression: false }, { noiseSuppression: true })), 'unsupported');
  assert.equal(probeNoiseReport(track({ noiseSuppression: true }, {}, true)), 'unreported');
  assert.equal(probeNoiseReport(track({ noiseSuppression: true }, { noiseSuppression: false })).valueOf(), 'off');
  assert.equal(probeNoiseReport(null), 'unreported');

  assert.deepEqual(verifyNativeNoiseOff(track({ noiseSuppression: true }, { noiseSuppression: false })), {
    ok: true,
    report: 'off',
    reason: null,
  });
  assert.equal(verifyNativeNoiseOff(track({ noiseSuppression: true }, { noiseSuppression: true })).reason, 'native-ns-conflict');
  assert.equal(verifyNativeNoiseOff(track({ noiseSuppression: true }, {})).reason, 'native-ns-unverified');
  assert.equal(verifyNativeNoiseOff(track({ noiseSuppression: false }, { noiseSuppression: false })).ok, false);
});

test('C03 约束异常按类型分类，不误报设备丢失', () => {
  const over = (constraint) => Object.assign(new DOMException('over', 'OverconstrainedError'), { constraint });
  assert.equal(classifyMicError(over('noiseSuppression')), 'native-ns-conflict');
  assert.equal(classifyMicError(over('deviceId')), 'device-missing');
  assert.equal(classifyMicError(new DOMException('denied', 'NotAllowedError')), 'permission-denied');
  assert.equal(classifyMicError(new DOMException('missing', 'NotFoundError')), 'device-missing');
  assert.equal(classifyMicError(new DOMException('busy', 'NotReadableError')), 'device-busy');
  assert.equal(classifyMicError(new DOMException('enc', 'EncodingError'), 'encoder'), 'encoder-error');
  assert.equal(classifyMicError(new DOMException('bad', 'AbortError'), 'processor'), 'processor-error');
  assert.equal(classifyMicError(new Error('boom')), 'unknown');
});

