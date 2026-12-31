import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { join, login, ptt, screenshot, toggleMic } from '../../tools/voice-e2e/browser/ui.mjs';

const HOST = 'ts6.xinmouren.cn';
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makePage({ evaluate = [], cdp } = {}) {
  const calls = [];
  const values = {};
  let evaluateIndex = 0;

  const record = (type, data = {}) => {
    calls.push({ type, ...data });
  };

  return {
    calls,
    values,
    async waitForFunction(...args) {
      record('waitForFunction', { args });
    },
    async waitForSelector(...args) {
      record('waitForSelector', { args });
    },
    async fill(selector, value) {
      record('fill', { selector, value });
      values[selector] = value;
    },
    async click(selector, options) {
      record('click', { selector, options });
    },
    async dblclick(selector, options) {
      record('dblclick', { selector, options });
    },
    async evaluate(_fn, arg) {
      record('evaluate', { arg });
      if (evaluateIndex >= evaluate.length) throw new Error('unexpected evaluate call');
      const item = evaluate[evaluateIndex++];
      return typeof item === 'function' ? await item(arg, values, calls) : item;
    },
    async cdp(method, params) {
      record('cdp', { method, params });
      return typeof cdp === 'function' ? await cdp(method, params) : { data: PNG_B64 };
    },
    keyboard: {
      async down(key) {
        record('keyboard.down', { key });
      },
      async up(key) {
        record('keyboard.up', { key });
      },
    },
  };
}

test('login 只接受唯一远端主机', async () => {
  await assert.rejects(() => login({}, { nick: '降噪甲01功能测试', host: 'pi.animal26.site' }), /严格等于/);
  await assert.rejects(() => login({}, { nick: '降噪甲01功能测试', host: `${HOST}:9987` }), /严格等于/);
});

test('login 在协议未勾选时拒绝操作且不代勾', async () => {
  const page = makePage({
    evaluate: [
      { login: true, server: false, signedIn: false },
      { found: true, checked: false, disabled: false, visible: true },
    ],
  });

  await assert.rejects(
    () => login(page, { nick: '降噪甲01功能测试', host: HOST }),
    /不会代勾/,
  );
  assert.equal(page.calls.filter((call) => call.type === 'click').length, 0);
  assert.equal(page.calls.filter((call) => call.type === 'fill').length, 0);
});

test('login 拒绝真实账号登录界面', async () => {
  const page = makePage({
    evaluate: [{ login: true, server: false, signedIn: true }],
  });

  await assert.rejects(
    () => login(page, { nick: '降噪甲01功能测试', host: HOST }),
    /真实账号/,
  );
  assert.equal(page.calls.filter((call) => call.type === 'click').length, 0);
});

test('login 只走游客页签并回读昵称和主机', async () => {
  const page = makePage({
    evaluate: [
      { login: true, server: false, signedIn: false },
      { found: true, checked: true, disabled: false, visible: true },
      { title: '游客登录', nick: true, addr: true, accountControls: 0, signedIn: false },
      (_arg, values) => values['css:#nick'],
      (_arg, values) => values['css:#addr'],
      { agreed: true, found: true, disabled: false },
    ],
  });

  const result = await login(page, { nick: '降噪甲01功能测试', host: HOST });
  assert.deepEqual(result, { host: HOST, nick: '降噪甲01功能测试' });
  assert.deepEqual(
    page.calls.filter((call) => call.type === 'fill').map((call) => [call.selector, call.value]),
    [
      ['css:#nick', '降噪甲01功能测试'],
      ['css:#addr', HOST],
    ],
  );
  assert.deepEqual(
    page.calls.filter((call) => call.type === 'click').map((call) => call.selector),
    ['role:tab[name="游客登录"]', 'role:button[name="以游客身份进入"]'],
  );
});

test('login 在昵称回读不一致时停止', async () => {
  const page = makePage({
    evaluate: [
      { login: true, server: false, signedIn: false },
      { found: true, checked: true, disabled: false, visible: true },
      { title: '游客登录', nick: true, addr: true, accountControls: 0, signedIn: false },
      '被浏览器截断的昵称',
    ],
  });

  await assert.rejects(
    () => login(page, { nick: '降噪甲01功能测试', host: HOST }),
    /昵称回读不一致/,
  );
  assert.equal(
    page.calls.some((call) => call.type === 'fill' && call.selector === 'css:#addr'),
    false,
  );
  assert.equal(
    page.calls.some(
      (call) => call.type === 'click' && call.selector === 'role:button[name="以游客身份进入"]',
    ),
    false,
  );
});

test('join 拒绝非法频道 ID', async () => {
  for (const invalid of [0, -1, 1.5, '01', 'abc', null]) {
    await assert.rejects(() => join({}, invalid), /正整数/);
  }
});

test('join 通过 data-channel-id 定位并在桌面端双击', async () => {
  const page = makePage({
    evaluate: [
      (arg) => {
        assert.equal(arg, '.sh-chan[data-channel-id="123"]');
        return { mobile: false, selected: false, name: '隔离频道' };
      },
    ],
  });

  const result = await join(page, '123');
  assert.deepEqual(result, { channelId: 123, name: '隔离频道', selected: false, mobile: false });
  assert.equal(
    page.calls.find((call) => call.type === 'waitForSelector').args[0],
    'css:.sh-chan[data-channel-id="123"]',
  );
  const doubleClick = page.calls.find((call) => call.type === 'dblclick');
  assert.equal(doubleClick.selector, 'css:.sh-chan[data-channel-id="123"]');
  assert.equal(page.calls.some((call) => call.type === 'click'), false);
});

test('join 移动端单击目标频道', async () => {
  const page = makePage({
    evaluate: [
      { mobile: true, selected: false, name: '隔离频道' },
    ],
  });

  await join(page, 9);
  const click = page.calls.find((call) => call.type === 'click');
  assert.equal(click.selector, 'css:.sh-chan[data-channel-id="9"]');
  assert.equal(page.calls.filter((call) => call.type === 'dblclick').length, 0);
});

test('join 已在目标频道时不重复点击', async () => {
  const page = makePage({
    evaluate: [
      { mobile: false, selected: true, name: '隔离频道' },
    ],
  });

  const result = await join(page, 9);
  assert.equal(result.selected, true);
  assert.equal(page.calls.some((call) => call.type === 'click' || call.type === 'dblclick'), false);
});

test('join 找不到频道时失败且不点击', async () => {
  const page = makePage({ evaluate: [null] });

  await assert.rejects(() => join(page, 404), /未找到频道 404/);
  assert.equal(page.calls.some((call) => call.type === 'click' || call.type === 'dblclick'), false);
});

test('toggleMic 只点击真实开闭麦按钮', async () => {
  const page = makePage();
  await toggleMic(page);

  const actions = page.calls.filter((call) => call.type === 'waitForSelector' || call.type === 'click');
  assert.equal(actions.length, 2);
  for (const call of actions) {
    assert.match(call.args?.[0] ?? call.selector, /button\[aria-label="开麦"\], .*button\[aria-label="闭麦"\]/);
    assert.doesNotMatch(call.args?.[0] ?? call.selector, /按住说话|取消静音|暂离/);
  }
});

test('ptt 通过后台键盘按住和释放 Space', async () => {
  const page = makePage({ evaluate: [undefined] });
  await ptt(page, true);
  await ptt(page, false);

  assert.deepEqual(
    page.calls.map((call) => call.type),
    [
      'evaluate',
      'keyboard.down',
      'keyboard.up',
    ],
  );
  assert.deepEqual(
    page.calls.filter((call) => call.type.startsWith('keyboard')).map((call) => [call.type, call.key]),
    [
      ['keyboard.down', 'Space'],
      ['keyboard.up', 'Space'],
    ],
  );
  await assert.rejects(() => ptt(page, 'true'), /布尔值/);
});

test('screenshot 拒绝不安全输出路径和扩展名', async () => {
  await assert.rejects(() => screenshot({}, 'relative.png'), /绝对路径/);
  await assert.rejects(() => screenshot({}, path.resolve('public', 'shot.png')), /public 或 dist/);
  await assert.rejects(() => screenshot({}, path.resolve('dist', 'shot.png')), /public 或 dist/);
  await assert.rejects(() => screenshot({}, path.resolve('shot.jpg')), /\.png/);
});

test('screenshot 先校验遮挡和 PNG 再写入', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huixiang-ui-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'nested', 'evidence.png');
  let composedInput = null;

  const page = makePage({
    evaluate: [
      (arg) => {
        assert.ok(arg.sensitiveSelectors.includes('.sh-member'));
        assert.ok(arg.sensitiveSelectors.includes('.sh-member-name'));
        assert.ok(arg.sensitiveSelectors.includes('.sh-chat-sub'));
        return {
          crops: [
            {
              label: 'self',
              selector: '.sh-me',
              x: 10,
              y: 20,
              width: 1,
              height: 1,
              masks: [{ x: 0, y: 0, width: 1, height: 1 }],
            },
          ],
        };
      },
      true,
      undefined,
      (arg) => {
        composedInput = arg;
        return {
          dataUrl: `data:image/png;base64,${PNG_B64}`,
          width: 1,
          height: 1,
          masks: 1,
          verified: true,
        };
      },
    ],
  });

  const result = await screenshot(page, output);
  assert.equal(result, path.resolve(output));
  assert.deepEqual(await fs.readFile(output), Buffer.from(PNG_B64, 'base64'));
  const cdpCall = page.calls.find((call) => call.type === 'cdp');
  assert.equal(cdpCall.method, 'Page.captureScreenshot');
  assert.deepEqual(cdpCall.params.clip, { x: 10, y: 20, width: 1, height: 1, scale: 1 });
  assert.equal(composedInput.shots.length, 1);
  assert.equal(composedInput.shots[0].masks.length, 1);
  assert.match(composedInput.shots[0].dataUrl, /^data:image\/png;base64,iVBOR/);
});

test('screenshot 采集失败时清理遮挡且不写文件', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huixiang-ui-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'failed.png');

  const page = makePage({
    evaluate: [
      {
        crops: [
          {
            label: 'login',
            selector: '.login-form',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            masks: [],
          },
        ],
      },
      undefined,
    ],
    cdp: async () => ({ data: 'not-png' }),
  });

  await assert.rejects(() => screenshot(page, output), /有效 PNG/);
  await assert.rejects(() => fs.stat(output), /ENOENT/);
  assert.equal(page.calls.filter((call) => call.type === 'evaluate').length, 2);
});

test('screenshot 遮挡校验失败时不落盘', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huixiang-ui-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'failed.png');

  const page = makePage({
    evaluate: [
      {
        crops: [
          {
            label: 'login',
            selector: '.login-form',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            masks: [{ x: 0, y: 0, width: 1, height: 1 }],
          },
        ],
      },
      true,
      undefined,
      {
        dataUrl: `data:image/png;base64,${PNG_B64}`,
        width: 1,
        height: 1,
        masks: 0,
        verified: false,
      },
    ],
  });

  await assert.rejects(() => screenshot(page, output), /遮挡/);
  await assert.rejects(() => fs.stat(output), /ENOENT/);
});
