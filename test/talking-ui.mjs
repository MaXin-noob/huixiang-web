#!/usr/bin/env node
// 说话提示冒烟：不连真服务器，也不碰真麦克风。
//
// 假 WebSocket 顶替网关，直接往页面里塞二进制语音帧——前端只认帧，不认服务器状态，
// 所以这条链路（收到帧 → 成员行点亮 + 绿点出现 → 断流/空帧 → 实时 talking 熄灭、
// 绿点粘滞至少 0.5s 再隐藏，粘滞期间再次说话会重新计时）能在 headless 里整条跑完。
//
// 用法：node talking-ui.mjs [url] [截图.png] [宽] [高]
//   node talking-ui.mjs http://127.0.0.1:4173/ talking.png
//   node talking-ui.mjs http://127.0.0.1:4173/ talking-390.png 390 844

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const out = process.argv[3] ?? 'talking.png';
const W = Number(process.argv[4] ?? 1440);
const H = Number(process.argv[5] ?? 900);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-talk-'));
const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-debugging-port=9224',
    `--user-data-dir=${profile}`,
    `--window-size=${W},${H}`,
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpReady() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9224/json/version');
      if (r.ok) return true;
    } catch {
      // 还没起来
    }
    await sleep(250);
  }
  return false;
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      p.resolve(m.result ?? m.error);
    }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', () => rej(new Error('CDP 连接失败')));
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, { resolve });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ready, send };
}

/** 假网关：state 里两个人的 talking 全是 false——亮不亮只由语音帧决定。 */
const FAKE = `
(() => {
  window.__sent = [];
  window.__errors = [];
  window.addEventListener('error', (e) => window.__errors.push(String(e.message)));

  const state = {
    t: 'state', phase: 'connected', error: null, address: 'test:9987', nickname: '昕某人',
    serverName: '测试服', welcome: '', ownId: 1, ownChannel: 10,
    inputMuted: false, outputMuted: false, clientCount: 2,
    server: null,
    tree: [{ id: 10, parent: 0, name: '大厅', display: '大厅', spacer: false, password: false,
      topic: '', codec: 4, neededTalkPower: 0, maxClients: -1,
      clients: [
        { id: 1, nickname: '昕某人', uid: 'me', talking: false, away: false, inputMuted: false,
          outputMuted: false, talkPower: 0, isTalker: false, priority: false, streaming: false,
          channelGroup: '', serverGroups: [] },
        { id: 2, nickname: '小明', uid: 'u2', talking: false, away: false, inputMuted: false,
          outputMuted: false, talkPower: 0, isTalker: false, priority: false, streaming: false,
          channelGroup: '', serverGroups: [] }
      ], children: [] }]
  };

  /** 用浏览器自己的 Opus 编码器做两段真帧：响的算说话，几乎无声的算开着麦的静音帧。 */
  window.__opus = (async () => {
    const encode = async (amp) => {
      const chunks = [];
      const enc = new AudioEncoder({
        output: (chunk) => {
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          chunks.push(b);
        },
        error: (e) => {
          window.__opusError = String(e);
        },
      });
      enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 40000 });
      const pcm = new Int16Array(960);
      for (let i = 0; i < 960; i++) {
        pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 32767 * amp);
      }
      enc.encode(new AudioData({
        format: 's16', sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1,
        timestamp: 0, data: pcm.buffer,
      }));
      await enc.flush();
      enc.close();
      return chunks[0];
    };
    window.__loud = await encode(0.5);
    window.__silent = await encode(0.0005);
  })().catch((e) => { window.__opusError = String((e && e.stack) || e); });

  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      window.__ws = this;
      setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 5);
    }
    send(data) {
      if (typeof data !== 'string') return;
      let m;
      try { m = JSON.parse(data); } catch { return; }
      window.__sent.push(m);
      if (m.t === 'auth') setTimeout(() => this.push({ t: 'ready' }), 5);
      if (m.t === 'connect') setTimeout(() => this.push(state), 5);
    }
    push(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
    /** 一帧下行语音：[2][codec][id 高][id 低][opus…]；packet 省略就是空帧（说完了）。 */
    voice(id, packet) {
      const data = packet ?? new Uint8Array(0);
      const buf = new Uint8Array(4 + data.length);
      buf[0] = 2; buf[1] = 4;
      buf[2] = (id >> 8) & 255; buf[3] = id & 255;
      buf.set(data, 4);
      this.onmessage && this.onmessage({ data: buf });
    }
    close() { this.readyState = 3; }
  }
  window.WebSocket = FakeSocket;

  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement('canvas');
      c.width = 320; c.height = 240;
      c.getContext('2d').fillRect(0, 0, 320, 240);
      return c.captureStream(5);
    };
  }
})();
`;

const cleanup = () => {
  try {
    proc.kill();
  } catch {
    // 已经退了
  }
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    // 文件还被占着，系统自己会清
  }
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `：${detail}` : ''}`);
};

(async () => {
  if (!(await cdpReady())) {
    console.error('Edge 的调试端口没起来');
    cleanup();
    process.exit(1);
  }

  const target = await fetch(`http://127.0.0.1:9224/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json());
  const { ready, send } = connect(target.webSocketDebuggerUrl);
  await ready;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: W < 600 });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
  await send('Page.navigate', { url });
  await sleep(2400);

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    return r?.result?.value;
  };

  await evaluate('window.__opus', true);
  const opusReady = await evaluate('Boolean(window.__loud && window.__silent)');
  check('测试用 Opus 帧已生成', opusReady === true, String(await evaluate('window.__opusError || ""')));

  // 切到游客登录页签，填地址和昵称，勾选同意，再进服务器
  await evaluate(`(() => {
    const tabs = [...document.querySelectorAll('[role="tab"], .semi-tabs-tab')];
    tabs.find((el) => el.textContent?.includes('游客登录'))?.click();
  })()`);
  await sleep(300);
  await evaluate(`(() => {
    const type = (el, text) => {
      if (!el) return;
      el.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    type(document.querySelector('input[placeholder="别人看到的名字"]'), '昕某人');
    type(document.querySelector('input[placeholder="请输入服务器地址"]'), 'test:9987');
    type(document.querySelector('input[placeholder="请输入网关访问口令"]'), 'test-token');
    const agree = document.querySelector('.login-agree input[type="checkbox"]');
    if (agree && !agree.checked) agree.click();
  })()`);
  await sleep(300);
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('以游客身份进入'))?.click()`);
  await sleep(1400);

  const ROW = '.sh-member';
  const LIVE_ROW = '.sh-member.talking';
  const DOT = '.sh-member-dot:not(.sh-member-dot-idle)';
  const count = (sel) => evaluate(`document.querySelectorAll('${sel}').length`);

  const rows = await count(ROW);
  check('左栏有两个成员', rows === 2, `row=${rows}`);

  const quietAtStart = await count(LIVE_ROW);
  const dotAtStart = await count(DOT);
  check('一开始没人说话，成员不亮', quietAtStart === 0 && dotAtStart === 0, `talking=${quietAtStart} dot=${dotAtStart}`);

  // 0. 开着麦但一直在发静音帧：不算说话（放在任何响帧之前，避免解码器上一帧的尾音干扰）
  await evaluate(`(() => {
    window.__burst = setInterval(() => window.__ws.voice(2, window.__silent), 20);
    setTimeout(() => clearInterval(window.__burst), 800);
  })()`);
  await sleep(400);
  const silentLit = await evaluate(`({ talking: document.querySelectorAll('${LIVE_ROW}').length, dots: document.querySelectorAll('${DOT}').length })`);
  check('静音帧不点亮成员也不亮绿点', silentLit.talking === 0 && silentLit.dots === 0, JSON.stringify(silentLit));
  await sleep(500);

  // 1. 小明发语音帧 → 成员行 talking + 绿点亮起
  await evaluate(`window.__ws.voice(2, window.__loud)`);
  await sleep(150);
  const lit = await evaluate(`(() => {
    const on = [...document.querySelectorAll('${LIVE_ROW}')];
    return {
      count: on.length,
      names: on.map(x => x.querySelector('.sh-member-name')?.textContent),
      dots: document.querySelectorAll('${DOT}').length,
    };
  })()`);
  check('收到语音帧后成员亮起', lit.count === 1 && lit.names?.[0] === '小明', JSON.stringify(lit.names));
  check('绿点跟随说话亮起', lit.dots === 1, `dot=${lit.dots}`);

  // 2. 空帧（明确的「说完了」）→ 实时 talking 立即熄灭，绿点粘滞至少 0.5 秒
  await evaluate(`window.__ws.voice(2)`);
  await sleep(80);
  const afterStop = await evaluate(`({ talking: document.querySelectorAll('${LIVE_ROW}').length, dots: document.querySelectorAll('${DOT}').length })`);
  check('空帧后实时 talking 立即熄灭', afterStop.talking === 0, `talking=${afterStop.talking}`);
  check('说话结束后绿点仍粘滞显示', afterStop.dots === 1, `dot=${afterStop.dots}`);

  await sleep(250);
  const stickyMid = await count(DOT);
  check('粘滞 300ms 时绿点仍在', stickyMid === 1, `dot=${stickyMid}`);

  // 3. 粘滞期间再次说话 → 重新计时并保持显示
  await evaluate(`window.__ws.voice(2, window.__loud)`);
  await sleep(100);
  const resumed = await evaluate(`({ talking: document.querySelectorAll('${LIVE_ROW}').length, dots: document.querySelectorAll('${DOT}').length })`);
  check('粘滞期间再次说话，绿点保持显示', resumed.talking === 1 && resumed.dots === 1, JSON.stringify(resumed));
  await evaluate(`window.__ws.voice(2)`);
  await sleep(300);
  const retimed = await evaluate(`({ talking: document.querySelectorAll('${LIVE_ROW}').length, dots: document.querySelectorAll('${DOT}').length })`);
  check('重新计时后 300ms 绿点仍在', retimed.talking === 0 && retimed.dots === 1, JSON.stringify(retimed));
  await sleep(350);
  const hidden = await count(DOT);
  check('粘滞超过 0.5s 后绿点隐藏', hidden === 0, `dot=${hidden}`);

  // 4. 单独空帧不该把绿点点亮
  await evaluate(`window.__ws.voice(2)`);
  await sleep(120);
  const emptyOnly = await count(DOT);
  check('空帧不会点亮绿点', emptyOnly === 0, `dot=${emptyOnly}`);

  // 5. 回到静默态不残留
  await sleep(400);
  const clean = await evaluate(`(() => ({
    talking: document.querySelectorAll('.talking, .sh-member-dot:not(.sh-member-dot-idle)').length,
    errors: window.__errors,
  }))()`);
  check('静默后无残留', clean.talking === 0, `残留=${clean.talking}`);
  check('全程没有页面报错', Array.isArray(clean.errors) && clean.errors.length === 0, JSON.stringify(clean.errors));

  // 截图留档：亮着的时候拍一张
  await evaluate(`(() => {
    window.__burst = setInterval(() => window.__ws.voice(2, window.__loud), 20);
    setTimeout(() => clearInterval(window.__burst), 2500);
  })()`);
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  if (shot?.data) fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));

  const pass = results.filter((r) => r.ok).length;
  console.log(`\n${pass}/${results.length} 通过${pass === results.length ? '' : ' —— 有失败项'}`);
  cleanup();
  process.exit(pass === results.length ? 0 : 1);
})();
