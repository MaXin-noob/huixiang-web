import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Radio, RadioGroup, Select, Switch, Toast } from '@douyinfe/semi-ui';
import { errorMessage, showError } from '../../feedback';
import { clientPlatformLabel, getHuiXiangClient } from '../../clientEnv';
import {
  checkClientUpdate,
  cloneClientSettings,
  getClientSettings,
  normalizeClientSettings,
  setClientSettings,
  setShortcutCapture,
  type ClientCloseBehavior,
  type ClientOverlayPosition,
  type ClientOverlaySize,
  type ClientSettings,
  type ClientShortcutKey,
  type ClientStartupBehavior,
  type ClientZoom,
} from '../../clientSettings';
import './client-settings.css';

const MAX_USERS_OPTIONS = Array.from({ length: 10 }, (_, i) => ({
  value: i + 1,
  label: `${i + 1} 人`,
}));

const OVERLAY_POSITION_OPTIONS = [
  { value: 'left', label: '左侧' },
  { value: 'right', label: '右侧' },
];

const OVERLAY_SIZE_OPTIONS = [
  { value: 'small', label: '小' },
  { value: 'medium', label: '中' },
  { value: 'large', label: '大' },
];

const SHORTCUT_ROWS: Array<{ key: ClientShortcutKey; label: string; desc: string }> = [
  { key: 'mute', label: '静音', desc: '切换麦克风开关，与左下角麦克风按钮一致。' },
  {
    key: 'pushToTalk',
    label: '按住说话',
    desc: '按住快捷键说话；需在「语音」中选择按住说话并开启麦克风。',
  },
  { key: 'toggleWindow', label: '显示 / 隐藏窗口', desc: '显示或隐藏客户端主窗口。' },
];

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);
const NAMED_KEYS: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

function eventModifiers(event: KeyboardEvent): string[] {
  const mods: string[] = [];
  if (event.ctrlKey) mods.push('Ctrl');
  if (event.shiftKey) mods.push('Shift');
  if (event.altKey) mods.push('Alt');
  if (event.metaKey) mods.push('Meta');
  return mods;
}

function acceleratorKey(event: KeyboardEvent): string | null {
  const { key, code } = event;
  if (key === ' ') return 'Space';
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key;
  if (NAMED_KEYS[key]) return NAMED_KEYS[key];
  const codeLetter = /^Key([A-Z])$/.exec(code);
  if (codeLetter) return codeLetter[1];
  const codeDigit = /^Digit([0-9])$/.exec(code);
  if (codeDigit) return codeDigit[1];
  const codeFunction = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (codeFunction) return code;
  if (code === 'Space') return 'Space';
  return null;
}

function SwitchRow(props: {
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { label, desc, checked, onChange } = props;
  return (
    <div className="sh-set-row us-setting-row us-client-switch-row">
      <div className="sh-set-row-text">
        <div className="sh-set-label">{label}</div>
        {desc && <div className="sh-set-desc">{desc}</div>}
      </div>
      <Switch
        className="sh-notify-switch us-notify-switch"
        size="default"
        checked={checked}
        onChange={(value) => onChange(value)}
        aria-label={label}
      />
    </div>
  );
}

function clampUsers(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 5;
  return Math.min(10, Math.max(1, Math.round(n)));
}

/**
 * 设置 → 客户端：仅当客户端注入了 `__HUIXIANG_CLIENT__` 时挂载。
 * 所有读写都走 `window.__TAURI_INTERNALS__.invoke`，浏览器不会触发任何 IPC。
 */
export default function ClientSettingsSection() {
  const isClient = getHuiXiangClient() !== null;
  const client = getHuiXiangClient();
  const [settings, setSettings] = useState<ClientSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [recordingKey, setRecordingKey] = useState<ClientShortcutKey | null>(null);
  const [shortcutHint, setShortcutHint] = useState('');

  const mountedRef = useRef(true);
  const settingsRef = useRef<ClientSettings | null>(null);
  const savedRef = useRef<ClientSettings | null>(null);
  const saveBusyRef = useRef(false);
  const saveDirtyRef = useRef(false);
  const recordingRef = useRef<ClientShortcutKey | null>(null);
  const captureActiveRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (captureActiveRef.current) {
        captureActiveRef.current = false;
        if (getHuiXiangClient()) {
          void setShortcutCapture(false).catch(() => {});
        }
      }
    };
  }, []);

  const runSaveLoop = useCallback(async () => {
    while (saveDirtyRef.current) {
      saveDirtyRef.current = false;
      const sent = settingsRef.current;
      if (!sent) break;
      try {
        const returned = await setClientSettings(cloneClientSettings(sent));
        savedRef.current = returned;
        // 期间用户又改了设置就别把旧返回值盖到新状态上。
        if (!saveDirtyRef.current && settingsRef.current === sent) {
          settingsRef.current = returned;
          if (mountedRef.current) setSettings(returned);
        }
      } catch (e) {
        if (mountedRef.current) {
          showError(errorMessage(e, '保存客户端设置失败'));
        }
        // 只有没有更新修改排队时才回滚；有更新修改则让下一轮提交最新值。
        if (!saveDirtyRef.current && settingsRef.current === sent) {
          const rollback = savedRef.current;
          if (rollback) {
            const restored = cloneClientSettings(rollback);
            settingsRef.current = restored;
            if (mountedRef.current) setSettings(restored);
          }
        }
      }
    }
    saveBusyRef.current = false;
    if (mountedRef.current) setSaving(false);
  }, []);

  const enqueueClientSave = useCallback(() => {
    saveDirtyRef.current = true;
    if (saveBusyRef.current) return;
    saveBusyRef.current = true;
    if (mountedRef.current) setSaving(true);
    void runSaveLoop();
  }, [runSaveLoop]);

  const applyClientSettings = useCallback(
    (mutate: (current: ClientSettings) => ClientSettings) => {
      const current = settingsRef.current;
      if (!current) return;
      const next = mutate(current);
      settingsRef.current = next;
      setSettings(next);
      enqueueClientSave();
    },
    [enqueueClientSave],
  );

  const updateField = useCallback(
    <K extends keyof ClientSettings>(key: K, value: ClientSettings[K]) => {
      applyClientSettings((current) => ({ ...current, [key]: value }));
    },
    [applyClientSettings],
  );

  const updateOverlay = useCallback(
    (patch: Partial<ClientSettings['overlay']>) => {
      applyClientSettings((current) => ({
        ...current,
        overlay: { ...current.overlay, ...patch },
      }));
    },
    [applyClientSettings],
  );

  const updateShortcut = useCallback(
    (key: ClientShortcutKey, value: string) => {
      applyClientSettings((current) => ({
        ...current,
        shortcuts: { ...current.shortcuts, [key]: value },
      }));
    },
    [applyClientSettings],
  );

  const finishShortcutRecording = useCallback(
    (commit?: { key: ClientShortcutKey; value: string }) => {
      const key = recordingRef.current;
      recordingRef.current = null;
      setRecordingKey(null);
      setShortcutHint('');
      if (captureActiveRef.current) {
        captureActiveRef.current = false;
        if (getHuiXiangClient()) {
          void setShortcutCapture(false).catch(() => {});
        }
      }
      if (commit && key === commit.key) updateShortcut(key, commit.value);
    },
    [updateShortcut],
  );

  const beginShortcutRecording = useCallback((key: ClientShortcutKey) => {
    if (!settingsRef.current || recordingRef.current === key) return;
    recordingRef.current = key;
    setRecordingKey(key);
    setShortcutHint('请按下快捷键（需包含修饰键）；Esc 取消，Backspace / Delete 清空。');
    if (!captureActiveRef.current && getHuiXiangClient()) {
      captureActiveRef.current = true;
      void setShortcutCapture(true).catch((e) => {
        captureActiveRef.current = false;
        if (mountedRef.current) {
          showError(errorMessage(e, '无法暂停全局快捷键'));
        }
      });
    }
  }, []);

  const clearShortcut = (key: ClientShortcutKey) => {
    if (recordingRef.current === key) {
      finishShortcutRecording({ key, value: '' });
    } else {
      updateShortcut(key, '');
    }
  };

  // 打开设置页时读取一次；失败可重试，且不影响其他设置分类。
  useEffect(() => {
    if (!isClient) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    getClientSettings()
      .then((loaded) => {
        if (cancelled) return;
        const normalized = normalizeClientSettings(loaded);
        settingsRef.current = normalized;
        savedRef.current = cloneClientSettings(normalized);
        setSettings(normalized);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(errorMessage(e, '读取客户端设置失败'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isClient, reloadTick]);

  // 录制快捷键：捕获阶段监听，避免触发页面内的空格按住说话等逻辑。
  useEffect(() => {
    if (!recordingKey) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const key = recordingRef.current;
      if (!key) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        finishShortcutRecording();
        return;
      }
      const mods = eventModifiers(event);
      if (MODIFIER_KEYS.has(event.key)) {
        setShortcutHint('继续按下主键；单独的修饰键不会保存。');
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && mods.length === 0) {
        finishShortcutRecording({ key, value: '' });
        return;
      }
      if (mods.length === 0) {
        setShortcutHint('快捷键至少需要包含一个修饰键（Ctrl / Shift / Alt / Meta）。');
        return;
      }
      const base = acceleratorKey(event);
      if (!base) {
        setShortcutHint('暂不支持这个按键，请使用字母、数字、空格、方向键或 F1–F12 等。');
        return;
      }
      finishShortcutRecording({ key, value: [...mods, base].join('+') });
    };
    const onWindowBlur = () => {
      if (recordingRef.current) finishShortcutRecording();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [recordingKey, finishShortcutRecording]);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const result = await checkClientUpdate();
      if (result.status === 'available') {
        const version = result.version?.trim().replace(/^v/i, '');
        Toast.info({
          content: version ? `发现新版本 v${version}` : '发现新版本',
          duration: 5000,
        });
      } else {
        Toast.info({ content: '当前已是最新版本' });
      }
    } catch (e) {
      if (mountedRef.current) showError(errorMessage(e, '检查更新失败'));
    } finally {
      if (mountedRef.current) setCheckingUpdate(false);
    }
  };

  const currentClientVersion = client?.version
    ? `v${client.version}${client.platform ? ` · ${clientPlatformLabel(client.platform)}` : ''}`
    : clientPlatformLabel(client?.platform) || '已检测到客户端';

  return (
    <section id="us-cat-client" className="us-cat-block" data-category="client">
      <div className="us-category-head">
        <h3 className="us-category-title">客户端</h3>
        <p className="us-category-desc">
          仅桌面客户端生效：启动与窗口、缩放、说话浮窗、客户端更新和全局快捷键。
        </p>
      </div>

      {loading && !settings && (
        <div className="us-client-state" role="status">
          正在读取客户端设置…
        </div>
      )}

      {loadError && !settings && (
        <div className="us-client-state us-client-error" role="alert">
          <div className="us-client-error-text">
            <span>{loadError}</span>
            <div className="us-device-note">该分类暂不可用，其他设置不受影响。</div>
          </div>
          <Button size="small" theme="borderless" onClick={() => setReloadTick((n) => n + 1)}>
            重试
          </Button>
        </div>
      )}

      {settings && (
        <>
          {saving && (
            <div className="us-client-state" role="status">
              正在保存…
            </div>
          )}

          <div className="us-section">
            <h4 className="us-section-title">启动与窗口</h4>
            <SwitchRow
              label="开机自启动"
              desc="登录 Windows 后自动启动回响客户端。"
              checked={settings.autostart}
              onChange={(checked) => updateField('autostart', checked)}
            />
            <div className="us-client-field">
              <div className="us-client-field-label">启动时</div>
              <RadioGroup
                className="sh-mode-group us-client-radio-group"
                type="button"
                value={settings.startupBehavior}
                aria-label="启动时"
                onChange={(e) =>
                  updateField('startupBehavior', e.target.value as ClientStartupBehavior)
                }
              >
                <Radio value="normal">普通启动</Radio>
                <Radio value="maximized">最大化</Radio>
                <Radio value="minimized">最小化到托盘</Radio>
              </RadioGroup>
            </div>
            <div className="us-client-field">
              <div className="us-client-field-label">关闭窗口时</div>
              <RadioGroup
                className="sh-mode-group us-client-radio-group"
                type="button"
                value={settings.closeBehavior}
                aria-label="关闭窗口时"
                onChange={(e) =>
                  updateField('closeBehavior', e.target.value as ClientCloseBehavior)
                }
              >
                <Radio value="tray">最小化到托盘</Radio>
                <Radio value="quit">退出应用</Radio>
              </RadioGroup>
            </div>
            <SwitchRow
              label="记住窗口位置和大小"
              desc="下次启动时恢复上次窗口的位置与尺寸。"
              checked={settings.rememberWindowState}
              onChange={(checked) => updateField('rememberWindowState', checked)}
            />
          </div>

          <div className="us-section">
            <h4 className="us-section-title">界面缩放</h4>
            <p className="us-desc">调整客户端页面整体显示大小，100% 为标准大小。</p>
            <RadioGroup
              className="sh-mode-group us-client-radio-group"
              type="button"
              value={String(settings.zoom)}
              aria-label="界面缩放"
              onChange={(e) => updateField('zoom', Number(e.target.value) as ClientZoom)}
            >
              <Radio value="100">100%</Radio>
              <Radio value="110">110%</Radio>
              <Radio value="125">125%</Radio>
            </RadioGroup>
          </div>

          <div className="us-section">
            <h4 className="us-section-title">说话头像浮窗</h4>
            <SwitchRow
              label="显示说话头像浮窗"
              desc="在桌面上悬浮显示正在说话的成员头像。"
              checked={settings.overlay.enabled}
              onChange={(checked) => updateOverlay({ enabled: checked })}
            />
            <div className="us-client-grid">
              <div className="us-client-field">
                <label className="us-client-field-label" htmlFor="us-client-overlay-max">
                  最多显示人数
                </label>
                <Select
                  id="us-client-overlay-max"
                  className="us-client-select"
                  value={settings.overlay.maxUsers}
                  optionList={MAX_USERS_OPTIONS}
                  aria-label="最多显示人数"
                  onChange={(value) => updateOverlay({ maxUsers: clampUsers(value) })}
                />
              </div>
              <div className="us-client-field">
                <label className="us-client-field-label" htmlFor="us-client-overlay-position">
                  位置
                </label>
                <Select
                  id="us-client-overlay-position"
                  className="us-client-select"
                  value={settings.overlay.position}
                  optionList={OVERLAY_POSITION_OPTIONS}
                  aria-label="浮窗位置"
                  onChange={(value) =>
                    updateOverlay({
                      position: (value === 'right'
                        ? 'right'
                        : 'left') as ClientOverlayPosition,
                    })
                  }
                />
              </div>
              <div className="us-client-field">
                <label className="us-client-field-label" htmlFor="us-client-overlay-size">
                  大小
                </label>
                <Select
                  id="us-client-overlay-size"
                  className="us-client-select"
                  value={settings.overlay.size}
                  optionList={OVERLAY_SIZE_OPTIONS}
                  aria-label="浮窗大小"
                  onChange={(value) =>
                    updateOverlay({
                      size: (value === 'small' || value === 'large'
                        ? value
                        : 'medium') as ClientOverlaySize,
                    })
                  }
                />
              </div>
            </div>
          </div>

          <div className="us-section">
            <h4 className="us-section-title">客户端更新</h4>
            <SwitchRow
              label="启动时自动检查更新"
              desc="客户端启动后自动检查是否有新版本。"
              checked={settings.autoCheckUpdate}
              onChange={(checked) => updateField('autoCheckUpdate', checked)}
            />
            <div className="us-version-row">
              <div className="us-version-info">
                <span className="us-version-label">当前客户端版本</span>
                <span className="us-version-value">{currentClientVersion}</span>
              </div>
              <Button
                className="us-settings-check-update"
                htmlType="button"
                theme="borderless"
                type="tertiary"
                loading={checkingUpdate}
                disabled={checkingUpdate}
                onClick={() => void handleCheckUpdate()}
              >
                检查更新
              </Button>
            </div>
            <p className="us-device-note">
              发现新版本时，客户端会弹出原生确认框引导下载并安装更新。
            </p>
          </div>

          <div className="us-section">
            <h4 className="us-section-title">全局快捷键</h4>
            <p className="us-desc">
              点击输入框开始录制，至少包含一个修饰键。Esc 取消，Backspace / Delete
              清空（禁用）。
            </p>
            <div className="us-client-shortcuts">
              {SHORTCUT_ROWS.map((row) => {
                const value = settings.shortcuts[row.key];
                const recording = recordingKey === row.key;
                return (
                  <div key={row.key} className="us-client-shortcut-row">
                    <div className="us-client-shortcut-text">
                      <div className="sh-set-label">{row.label}</div>
                      <div className="sh-set-desc">{row.desc}</div>
                    </div>
                    <div className="us-client-shortcut-control">
                      <Input
                        className="us-client-shortcut-input"
                        value={recording ? '' : value}
                        placeholder={recording ? '按下快捷键…' : '未设置（点击录制）'}
                        readOnly
                        aria-label={`${row.label}快捷键`}
                        onFocus={() => beginShortcutRecording(row.key)}
                        onClick={() => {
                          if (recordingRef.current !== row.key) {
                            beginShortcutRecording(row.key);
                          }
                        }}
                        onBlur={() => {
                          if (recordingRef.current === row.key) {
                            finishShortcutRecording();
                          }
                        }}
                      />
                      {value && (
                        <Button
                          size="small"
                          theme="borderless"
                          htmlType="button"
                          onClick={() => clearShortcut(row.key)}
                        >
                          清空
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {shortcutHint && (
              <div className="sh-set-hint us-client-hint" role="status">
                {shortcutHint}
              </div>
            )}
            <p className="us-device-note">
              「按住说话」与页面内按住空格一致：说话方式需为「按住说话」且麦克风已开启才会发送语音。
            </p>
          </div>

          <div className="us-section">
            <h4 className="us-section-title">托盘菜单</h4>
            <p className="us-desc">
              托盘菜单提供「显示窗口 / 静音 / 退出」三项，由客户端固定提供，无需配置。
            </p>
          </div>
        </>
      )}
    </section>
  );
}
