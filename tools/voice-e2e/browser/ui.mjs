import fs from 'node:fs/promises';
import path from 'node:path';

const TARGET_HOST = 'ts6.xinmouren.cn';
const WAIT_MS = 10_000;
const SCREENSHOT_SENSITIVE_SELECTORS = [
  'input[type="password"]',
  'input[type="email"]',
  '#account-email',
  '#account-password',
  '#account-otp',
  '#token',
  '#server-pwd',
  '[autocomplete="one-time-code"]',
  '[data-sensitive]',
  '.semi-avatar',
  '.login-account',
  '.saved-list',
  '.recent',
  '.sh-chat-sub',
  '.sh-member',
  '.sh-member-name',
];
const SCREENSHOT_OVERLAY_SELECTORS = [
  '.semi-modal',
  '.semi-popover',
  '.semi-dropdown',
  '.semi-tooltip',
  '.semi-toast',
  '.semi-notification',
  '.presence-toast',
  '.recovery-notice',
  '.sh-more',
  '.sh-more-backdrop',
  '.files-sheet',
  '[role="dialog"]',
  '[role="tooltip"]',
];

function assertPage(page, methods) {
  if (!page || typeof page !== 'object') {
    throw new TypeError('page 必须是 ego-browser Page');
  }
  for (const method of methods) {
    if (typeof page[method] !== 'function') {
      throw new TypeError(`ego-browser Page 缺少 ${method}()`);
    }
  }
}

function makeToken(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function validatePlan(plan) {
  if (!plan || plan.error) throw new Error(plan?.error || '无法生成安全截图区域');
  if (!Array.isArray(plan.crops) || plan.crops.length === 0) {
    throw new Error('截图计划为空');
  }
  for (const crop of plan.crops) {
    for (const key of ['x', 'y', 'width', 'height']) {
      if (!Number.isInteger(crop[key]) || (key === 'width' || key === 'height' ? crop[key] <= 0 : crop[key] < 0)) {
        throw new Error(`截图区域无效：${key}`);
      }
    }
    if (typeof crop.selector !== 'string' || !Array.isArray(crop.masks)) {
      throw new Error('截图裁剪信息无效');
    }
    for (const mask of crop.masks) {
      for (const key of ['x', 'y', 'width', 'height']) {
        if (!Number.isInteger(mask[key]) || (key === 'width' || key === 'height' ? mask[key] <= 0 : mask[key] < 0)) {
          throw new Error(`遮挡区域无效：${key}`);
        }
      }
      if (mask.x + mask.width > crop.width || mask.y + mask.height > crop.height) {
        throw new Error('遮挡区域超出截图范围');
      }
    }
  }
}

function outputPathOrThrow(outputPath) {
  if (typeof outputPath !== 'string' || !outputPath.trim()) {
    throw new TypeError('截图输出路径不能为空');
  }
  if (!path.isAbsolute(outputPath)) {
    throw new Error('截图输出路径必须是绝对路径');
  }
  const resolved = path.resolve(outputPath);
  const segments = resolved.toLowerCase().split(/[\\/]+/);
  if (segments.includes('public') || segments.includes('dist')) {
    throw new Error('禁止把测试截图写入 public 或 dist');
  }
  if (path.extname(resolved).toLowerCase() !== '.png') {
    throw new Error('截图输出路径必须以 .png 结尾');
  }
  return resolved;
}

function decodePngDataUrl(dataUrl) {
  const prefix = 'data:image/png;base64,';
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
    throw new Error('截图结果不是 PNG 数据');
  }
  const png = Buffer.from(dataUrl.slice(prefix.length), 'base64');
  if (png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('截图像素文件无效');
  }
  return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

export async function login(page, { nick, host } = {}) {
  if (host !== TARGET_HOST) {
    throw new Error(`拒绝登录：host 必须严格等于 ${TARGET_HOST}`);
  }
  if (typeof nick !== 'string') throw new TypeError('昵称必须是字符串');
  const wantedNick = nick.trim();
  if (!wantedNick || wantedNick.length > 30 || /[\u0000-\u001f\u007f]/.test(wantedNick)) {
    throw new Error('昵称必须为 1–30 个字符且不能包含换行或控制字符');
  }

  assertPage(page, ['waitForFunction', 'waitForSelector', 'evaluate', 'fill', 'click']);
  await page.waitForFunction(
    () => Boolean(document.querySelector('.login-shell, .sh-shell')),
    undefined,
    { timeout: WAIT_MS },
  );

  const surface = await page.evaluate(() => ({
    login: Boolean(document.querySelector('.login-shell')),
    server: Boolean(document.querySelector('.sh-shell')),
    signedIn: Boolean(document.querySelector('.account-lobby, .direct-join')),
  }));
  if (surface.server || !surface.login) throw new Error('当前页面不是回响登录页');
  if (surface.signedIn) throw new Error('检测到真实账号登录界面，拒绝切换到游客登录');

  const agreement = await page.evaluate(() => {
    const box = document.querySelector('.login-agree input[type="checkbox"]');
    const label = document.querySelector('.login-agree');
    const rect = label?.getBoundingClientRect();
    return {
      found: Boolean(box),
      checked: Boolean(box?.checked),
      disabled: Boolean(box?.disabled),
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
    };
  });
  if (!agreement.found || !agreement.visible) {
    throw new Error('登录页缺少协议勾选控件');
  }
  if (agreement.disabled || !agreement.checked) {
    throw new Error('请先人工阅读并同意用户服务协议和隐私政策，测试脚本不会代勾');
  }

  await page.click('role:tab[name="游客登录"]');
  await page.waitForSelector('css:#nick', { state: 'visible', timeout: WAIT_MS });
  const guestForm = await page.evaluate(() => ({
    title: document.querySelector('.login-title')?.textContent?.trim() ?? '',
    nick: Boolean(document.querySelector('#nick')),
    addr: Boolean(document.querySelector('#addr')),
    accountControls: document.querySelectorAll('#account-email, #account-password, #account-otp').length,
    signedIn: Boolean(document.querySelector('.account-lobby, .direct-join')),
  }));
  if (
    guestForm.title !== '游客登录' ||
    !guestForm.nick ||
    !guestForm.addr ||
    guestForm.accountControls !== 0 ||
    guestForm.signedIn
  ) {
    throw new Error('未能进入纯游客登录表单');
  }

  await page.fill('css:#nick', wantedNick);
  const readNick = await page.evaluate(() => document.querySelector('#nick')?.value ?? null);
  if (readNick !== wantedNick) throw new Error('昵称回读不一致');

  await page.fill('css:#addr', TARGET_HOST);
  const readHost = await page.evaluate(() => document.querySelector('#addr')?.value ?? null);
  if (readHost !== TARGET_HOST) throw new Error('服务器地址回读不一致');

  const ready = await page.evaluate(() => {
    const box = document.querySelector('.login-agree input[type="checkbox"]');
    const button = [...document.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === '以游客身份进入',
    );
    return {
      agreed: Boolean(box?.checked),
      found: Boolean(button),
      disabled: Boolean(button?.disabled),
    };
  });
  if (!ready.agreed) throw new Error('协议勾选状态已失效');
  if (!ready.found || ready.disabled) throw new Error('游客登录按钮不可用，请检查页面提示');

  await page.click('role:button[name="以游客身份进入"]');
  return { host: TARGET_HOST, nick: wantedNick };
}

export async function join(page, channelId) {
  const idText =
    typeof channelId === 'number'
      ? Number.isSafeInteger(channelId)
        ? String(channelId)
        : ''
      : typeof channelId === 'string'
        ? channelId.trim()
        : '';
  if (!/^[1-9]\d*$/.test(idText) || !Number.isSafeInteger(Number(idText))) {
    throw new TypeError('channelId 必须是正整数');
  }
  const id = Number(idText);

  assertPage(page, ['waitForSelector', 'evaluate', 'click', 'dblclick']);
  const cssSelector = `.sh-chan[data-channel-id="${id}"]`;
  try {
    await page.waitForSelector(`css:${cssSelector}`, { state: 'visible', timeout: WAIT_MS });
  } catch (error) {
    throw new Error(`频道列表中未找到频道 ${id}`, { cause: error });
  }

  const target = await page.evaluate((selector) => {
    const row = document.querySelector(selector);
    if (!row) return null;
    return {
      mobile: window.matchMedia?.('(max-width: 767px)').matches === true,
      selected: row.classList.contains('selected'),
      name: row.querySelector('.sh-chan-name')?.textContent?.trim() ?? '',
    };
  }, cssSelector);
  if (!target) throw new Error(`频道列表中未找到频道 ${id}`);

  if (!target.selected) {
    if (target.mobile) await page.click(`css:${cssSelector}`);
    else await page.dblclick(`css:${cssSelector}`);
  }
  return { channelId: id, name: target.name, selected: target.selected, mobile: target.mobile };
}

export async function toggleMic(page) {
  assertPage(page, ['waitForSelector', 'click']);
  const selector =
    'css:.sh-me-actions button[aria-label="开麦"], .sh-me-actions button[aria-label="闭麦"]';
  await page.waitForSelector(selector, { state: 'visible', timeout: WAIT_MS });
  await page.click(selector);
}

export async function ptt(page, down) {
  if (typeof down !== 'boolean') throw new TypeError('down 必须是布尔值');
  assertPage(page, down ? ['evaluate'] : []);
  if (!page.keyboard || typeof page.keyboard.down !== 'function' || typeof page.keyboard.up !== 'function') {
    throw new TypeError('ego-browser Page 缺少 keyboard.down()/up()');
  }
  if (down) {
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.down('Space');
  } else {
    await page.keyboard.up('Space');
  }
}

export async function screenshot(page, outputPath) {
  const targetPath = outputPathOrThrow(outputPath);
  assertPage(page, ['evaluate', 'cdp']);

  const token = makeToken('voice-e2e-redact');
  const shots = [];

  try {
    const plan = await page.evaluate(
      ({ token: redactToken, sensitiveSelectors, overlaySelectors }) => {
        const visibleRect = (element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width < 1 || rect.height < 1) return null;
          const style = getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
            return null;
          }
          return rect;
        };
        const scrollX = window.scrollX;
        const scrollY = window.scrollY;
        const viewportCrop = (selector, label) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const rect = visibleRect(element);
          if (!rect) return null;
          const x = Math.max(0, Math.floor(rect.left));
          const y = Math.max(0, Math.floor(rect.top));
          const right = Math.min(window.innerWidth, Math.ceil(rect.right));
          const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
          if (right <= x || bottom <= y) return null;
          return {
            label,
            selector,
            x: x + scrollX,
            y: y + scrollY,
            width: right - x,
            height: bottom - y,
            masks: [],
            viewportX: x,
            viewportY: y,
          };
        };

        const crops = [];
        if (document.querySelector('#hx-line')) {
          const panel = viewportCrop('#hx-line', 'line');
          if (panel) crops.push(panel);
        } else if (document.querySelector('.login-shell')) {
          if (document.querySelector('.account-lobby, .direct-join')) {
            return { error: '检测到真实账号登录界面，拒绝截图' };
          }
          const form = viewportCrop('.login-form', 'login');
          if (form) crops.push(form);
        } else if (document.querySelector('.sh-shell')) {
          for (const [selector, label] of [
            ['.sh-chat-title', 'channel'],
            ['.sh-me', 'self'],
          ]) {
            const crop = viewportCrop(selector, label);
            if (crop) crops.push(crop);
          }
        }
        if (!crops.length) return { error: '找不到可安全截图的目标区域' };

        const sensitive = [];
        for (const element of document.querySelectorAll(sensitiveSelectors.join(','))) {
          const container =
            element.matches('input') && element.closest('.login-field')
              ? element.closest('.login-field')
              : element;
          const rect = visibleRect(container);
          if (rect) sensitive.push(rect);
        }
        const overlays = [];
        for (const element of document.querySelectorAll(overlaySelectors.join(','))) {
          const rect = visibleRect(element);
          if (rect) overlays.push(rect);
        }

        const addMasks = (rects, crop, isOverlay) => {
          for (const rect of rects) {
            const left = Math.max(crop.viewportX, Math.floor(rect.left));
            const top = Math.max(crop.viewportY, Math.floor(rect.top));
            const right = Math.min(crop.viewportX + crop.width, Math.ceil(rect.right));
            const bottom = Math.min(crop.viewportY + crop.height, Math.ceil(rect.bottom));
            if (right <= left || bottom <= top) continue;
            const mask = {
              x: left - crop.viewportX,
              y: top - crop.viewportY,
              width: right - left,
              height: bottom - top,
            };
            if (isOverlay && mask.width * mask.height > crop.width * crop.height * 0.5) {
              return '浮层遮挡截图区域，拒绝截图';
            }
            crop.masks.push(mask);
          }
          return '';
        };
        for (const crop of crops) {
          const sensitiveError = addMasks(sensitive, crop, false);
          if (sensitiveError) return { error: sensitiveError };
          const overlayError = addMasks(overlays, crop, true);
          if (overlayError) return { error: overlayError };
        }

        const style = document.createElement('style');
        style.dataset.voiceE2eRedact = redactToken;
        style.textContent = `${[...sensitiveSelectors, ...overlaySelectors].join(',')}{visibility:hidden!important;opacity:0!important}`;
        document.head.appendChild(style);
        return {
          crops: crops.map(({ viewportX: _viewportX, viewportY: _viewportY, ...crop }) => crop),
        };
      },
      {
        token,
        sensitiveSelectors: SCREENSHOT_SENSITIVE_SELECTORS,
        overlaySelectors: SCREENSHOT_OVERLAY_SELECTORS,
      },
    );
    validatePlan(plan);

    for (const crop of plan.crops) {
      const result = await page.cdp('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
        clip: { x: crop.x, y: crop.y, width: crop.width, height: crop.height, scale: 1 },
      });
      if (typeof result?.data !== 'string' || !result.data.startsWith('iVBORw0KGgo')) {
        throw new Error('ego-browser 未返回有效 PNG 截图');
      }
      shots.push({ ...crop, dataUrl: `data:image/png;base64,${result.data}` });
    }

    const stable = await page.evaluate(
      ({ token: redactToken, crops }) => {
        if (!document.querySelector(`style[data-voice-e2e-redact="${redactToken}"]`)) return false;
        for (const crop of crops) {
          const element = document.querySelector(crop.selector);
          if (!element) return false;
          const rect = element.getBoundingClientRect();
          const viewportX = Math.max(0, Math.floor(rect.left));
          const viewportY = Math.max(0, Math.floor(rect.top));
          const right = Math.min(window.innerWidth, Math.ceil(rect.right));
          const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
          const x = viewportX + window.scrollX;
          const y = viewportY + window.scrollY;
          if (x !== crop.x || y !== crop.y || right - viewportX !== crop.width || bottom - viewportY !== crop.height) {
            return false;
          }
        }
        return true;
      },
      {
        token,
        crops: plan.crops.map(({ selector, x, y, width, height }) => ({
          selector,
          x,
          y,
          width,
          height,
        })),
      },
    );
    if (!stable) throw new Error('截图期间页面布局已变化，已取消写入');
  } finally {
    await page
      .evaluate((redactToken) => {
        document.querySelector(`style[data-voice-e2e-redact="${redactToken}"]`)?.remove();
      }, token)
      .catch(() => {});
  }

  const expectedMasks = shots.reduce((count, shot) => count + shot.masks.length, 0);
  const composed = await page.evaluate(async ({ shots: captures }) => {
    const gap = 8;
    const width = Math.max(...captures.map((item) => item.width));
    const height =
      captures.reduce((total, item) => total + item.height, 0) + gap * (captures.length - 1);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return { error: '无法创建截图画布' };
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);

    const loadImage = (src) =>
      new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('无法解码截图片段'));
        image.src = src;
      });

    let top = 0;
    let verifiedMasks = 0;
    for (const capture of captures) {
      const image = await loadImage(capture.dataUrl);
      context.drawImage(image, 0, top, capture.width, capture.height);
      for (const mask of capture.masks) {
        context.fillStyle = '#000';
        context.fillRect(mask.x, top + mask.y, mask.width, mask.height);
        const pixel = context.getImageData(
          mask.x + Math.floor(mask.width / 2),
          top + mask.y + Math.floor(mask.height / 2),
          1,
          1,
        ).data;
        if (pixel[0] !== 0 || pixel[1] !== 0 || pixel[2] !== 0 || pixel[3] !== 255) {
          return { error: '敏感区域遮挡校验失败' };
        }
        verifiedMasks += 1;
      }
      top += capture.height + gap;
    }
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width,
      height,
      masks: verifiedMasks,
      verified: true,
    };
  }, { shots });

  if (!composed || composed.error) throw new Error(composed?.error || '截图合成失败');
  if (!composed.verified || composed.masks !== expectedMasks) {
    throw new Error('敏感区域遮挡未全部通过校验');
  }
  const decoded = decodePngDataUrl(composed.dataUrl);
  if (decoded.width !== composed.width || decoded.height !== composed.height) {
    throw new Error('截图尺寸校验失败');
  }
  if (decoded.png.length > 25 * 1024 * 1024) throw new Error('截图文件过大');

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, decoded.png, { mode: 0o600 });
  return targetPath;
}
