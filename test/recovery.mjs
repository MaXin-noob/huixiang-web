// node --experimental-strip-types --test test/recovery.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Recovery, mayResumeMic } from '../src/recovery.ts';

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  const calls = [], joins = [], results = [];
  const g = {
    supportsRecovery: true,
    connect: (...args) => calls.push(args),
    join: (...args) => joins.push(args),
    leave: () => g.left = true,
  };
  const s = { phase: 'connected', voiceUid: 'same', ownId: 1, address: 'example:9999', ownChannel: 5 };
  const r = new Recovery();
  r.options = { guest: true, host: 'example', port: 9999, password: 'test', identity: 'local' };
  r.hooks = {
    enabled: () => true, gateway: () => g, open: async () => g,
    pause: () => true, render: view => g.view = view,
    resume: (...args) => results.push(args), channel: (_, id) => ({ name: String(id), clients: [{ id: 1 }] }),
  };
  r.confirm(s);
  t.after(() => { r.reset(); delete navigator.onLine; });
  return { r, s, g, calls, joins, results, clock: t.mock.timers };
}

test('mic deadline includes 60 seconds and is rechecked after acquisition', () => {
  for (const n of [59000, 60000, 60001, 61000, -1])
    assert.equal(mayResumeMic(0, n), n >= 0 && n <= 60000);
});

test('one attempt across wake and click, preserves destination for 20 cycles', async t => {
  const { r, s, calls, results, joins } = fixture(t);
  for (let i = 0; i < 20; i++) {
    r.lost(Date.now());
    r.retry(); r.retry(true); r.tick();
    await Promise.resolve();
    assert.equal(calls.length, i + 1);
    const [opts, recovery, uid] = calls[i];
    assert.equal(opts.port, 9999);
    assert.equal(opts.password, 'test');
    assert.equal(uid, s.voiceUid);
    r.snapshot({ ...s, recovery, ownChannel: 2 });
    r.snapshot({ ...s, recovery, ownChannel: 2 });
    assert.equal(joins.length, i + 1);
    r.snapshot({ ...s, recovery });
    assert.equal(results[i][1], Date.now());
  }
});

test('299s wake, 300s timeout, late success ignored, manual retry muted', async t => {
  const { r, s, g, calls, results, clock } = fixture(t);
  r.lost(Date.now());
  clock.setTime(Date.now() + 299000);
  r.retry();
  await Promise.resolve();
  clock.tick(1000);
  assert.ok(g.view.stopped && g.left);
  r.snapshot({ ...s, recovery: calls[0][1] });
  r.retry();
  assert.equal(results.length, 0);
  r.retry(true);
  await Promise.resolve();
  r.snapshot({ ...s, recovery: calls[1][1] });
  assert.equal(results[0][1], null);
});

test('channel denial and timeout keep the actual channel muted', async t => {
  const { r, s, g, calls, results, clock } = fixture(t);
  for (const error of ['full', 'deleted', 'password', 'permission', null]) {
    r.lost(Date.now()); r.retry();
    await Promise.resolve();
    const state = { ...s, recovery: calls.at(-1)[1], ownChannel: 2 };
    r.snapshot(state);
    if (error) r.snapshot({ ...state, joinError: error });
    else clock.tick(8000);
    assert.equal(results.at(-1)[0].ownChannel, 2);
    assert.equal(results.at(-1)[1], null);
    assert.ok(!g.left);
    r.confirm(s);
  }
});

test('offline sleep expires without a connection', async t => {
  const { r, g, calls, clock } = fixture(t);
  Object.defineProperty(navigator, 'onLine', { value: false });
  r.lost(Date.now());
  clock.setTime(Date.now() + 301000);
  r.retry();
  await Promise.resolve();
  assert.ok(g.view.stopped);
  assert.equal(calls.length, 0);
});

test('explicit channel wins, and a fresh password is cached only after confirmation', async t => {
  const { r, s, joins, calls, results } = fixture(t);
  r.lost(Date.now());
  r.join(9, 'new');
  r.retry();
  await Promise.resolve();
  const recovery = calls[0][1];
  r.snapshot({ ...s, recovery });
  assert.deepEqual(joins[0], [9, 'new', recovery]);
  r.snapshot({ ...s, recovery, ownChannel: 9 });
  assert.equal(results[0][1], null);
  r.lost(Date.now());
  r.retry();
  await Promise.resolve();
  r.snapshot({ ...s, recovery: calls[1][1] });
  assert.equal(joins[1][1], 'new');
});

test('unconfirmed channel and different identities never resume', async t => {
  const { r, g, s, results, calls } = fixture(t);
  r.lost(Date.now()); r.retry();
  await Promise.resolve();
  const recovery = calls[0][1];
  r.snapshot({ ...s, recovery, ownId: 0 });
  r.snapshot({ ...s, recovery, voiceUid: 'other' });
  assert.equal(results.length, 0);
  assert.ok(g.view.stopped);
});

test('backoff, switch-off and late responses', async t => {
  const { r, g, s, calls, clock, results } = fixture(t);
  r.lost(Date.now());
  for (const seconds of [1, 2, 4, 8, 15, 30, 30]) {
    const before = calls.length;
    clock.tick(seconds * 1000 - 1);
    await Promise.resolve();
    assert.equal(calls.length, before);
    clock.tick(1);
    await Promise.resolve();
    assert.equal(calls.length, before + 1);
    r.snapshot({ phase: 'idle', recovery: calls.at(-1)[1], disconnect: { retryable: true } });
  }
  r.hooks.enabled = () => false;
  r.tick();
  r.snapshot({ ...s, recovery: calls.at(-1)[1] });
  assert.ok(g.view.stopped);
  assert.equal(results.length, 0);
});

test('wrong account, expired account and cancellation cannot enter', async t => {
  const { r, g, s, calls } = fixture(t);
  r.options.guest = false;
  r.confirm(s, { phase: 'signedIn', email: 'first' });
  for (const account of [undefined, { phase: 'guest' }, { phase: 'signedIn', email: 'other' }]) {
    g.account = account;
    r.lost(Date.now()); r.retry(true);
    await Promise.resolve();
    assert.ok(g.view.stopped);
  }
  g.account = { phase: 'signedIn', email: 'first' };
  r.retry(true); r.reset();
  await Promise.resolve();
  assert.equal(calls.length, 0);
});
