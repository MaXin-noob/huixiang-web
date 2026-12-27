/**
 * 桌面客户端专属设置的类型与 IPC 封装。
 * 字段/命令/事件与客户端 task-67 约定保持一致；浏览器端不会调用这里。
 */

export type ClientCloseBehavior = 'tray' | 'quit';
export type ClientStartupBehavior = 'normal' | 'maximized' | 'minimized';
export type ClientZoom = 100 | 110 | 125;
export type ClientOverlayPosition = 'left' | 'right';
export type ClientOverlaySize = 'small' | 'medium' | 'large';
export type ClientShortcutKey = 'mute' | 'pushToTalk' | 'toggleWindow';

export interface ClientShortcuts {
  mute: string;
  pushToTalk: string;
  toggleWindow: string;
}

export interface ClientOverlaySettings {
  enabled: boolean;
  maxUsers: number;
  position: ClientOverlayPosition;
  size: ClientOverlaySize;
}

export interface ClientSettings {
  autostart: boolean;
  closeBehavior: ClientCloseBehavior;
  startupBehavior: ClientStartupBehavior;
  rememberWindowState: boolean;
  zoom: ClientZoom;
  autoCheckUpdate: boolean;
  overlay: ClientOverlaySettings;
  shortcuts: ClientShortcuts;
}

export interface ClientUpdateCheck {
  status: 'up-to-date' | 'available';
  version?: string;
  currentVersion?: string;
}

export type ClientCommandDetail =
  | { action: 'toggle-mute' }
  | { action: 'push-to-talk'; pressed: boolean };

export const CLIENT_COMMAND_EVENT = 'huixiang:client-command';

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  autostart: false,
  closeBehavior: 'tray',
  startupBehavior: 'normal',
  rememberWindowState: true,
  zoom: 100,
  autoCheckUpdate: true,
  overlay: {
    enabled: true,
    maxUsers: 5,
    position: 'left',
    size: 'medium',
  },
  shortcuts: {
    mute: 'Ctrl+Shift+M',
    pushToTalk: 'Ctrl+Shift+Space',
    toggleWindow: 'Ctrl+Shift+H',
  },
};

declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke?: (command: string, args?: Record<string, unknown>) => unknown;
    };
  }
}

export function cloneClientSettings(settings: ClientSettings): ClientSettings {
  return {
    ...settings,
    overlay: { ...settings.overlay },
    shortcuts: { ...settings.shortcuts },
  };
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function asZoom(value: unknown, fallback: ClientZoom): ClientZoom {
  const n = typeof value === 'number' ? value : Number(value);
  return n === 100 || n === 110 || n === 125 ? n : fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

/** 把客户端返回值补齐为完整设置，避免旧客户端缺字段时页面出现 undefined。 */
export function normalizeClientSettings(
  raw: unknown,
  fallback: ClientSettings = DEFAULT_CLIENT_SETTINGS,
): ClientSettings {
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawOverlay =
    source.overlay && typeof source.overlay === 'object'
      ? (source.overlay as Record<string, unknown>)
      : {};
  const rawShortcuts =
    source.shortcuts && typeof source.shortcuts === 'object'
      ? (source.shortcuts as Record<string, unknown>)
      : {};
  const rawMax = Number(rawOverlay.maxUsers);
  const maxUsers = Number.isFinite(rawMax)
    ? Math.min(10, Math.max(1, Math.round(rawMax)))
    : fallback.overlay.maxUsers;

  return {
    autostart: asBoolean(source.autostart, fallback.autostart),
    closeBehavior: asEnum(
      source.closeBehavior,
      ['tray', 'quit'] as const,
      fallback.closeBehavior,
    ),
    startupBehavior: asEnum(
      source.startupBehavior,
      ['normal', 'maximized', 'minimized'] as const,
      fallback.startupBehavior,
    ),
    rememberWindowState: asBoolean(source.rememberWindowState, fallback.rememberWindowState),
    zoom: asZoom(source.zoom, fallback.zoom),
    autoCheckUpdate: asBoolean(source.autoCheckUpdate, fallback.autoCheckUpdate),
    overlay: {
      enabled: asBoolean(rawOverlay.enabled, fallback.overlay.enabled),
      maxUsers,
      position: asEnum(
        rawOverlay.position,
        ['left', 'right'] as const,
        fallback.overlay.position,
      ),
      size: asEnum(
        rawOverlay.size,
        ['small', 'medium', 'large'] as const,
        fallback.overlay.size,
      ),
    },
    shortcuts: {
      mute: asString(rawShortcuts.mute, fallback.shortcuts.mute),
      pushToTalk: asString(rawShortcuts.pushToTalk, fallback.shortcuts.pushToTalk),
      toggleWindow: asString(rawShortcuts.toggleWindow, fallback.shortcuts.toggleWindow),
    },
  };
}

function invokeClient<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('当前环境不支持客户端设置'));
  }
  const internals = window.__TAURI_INTERNALS__;
  const invoke = internals?.invoke;
  if (!internals || typeof invoke !== 'function') {
    return Promise.reject(new Error('当前客户端不支持此设置，请更新客户端后重试'));
  }
  try {
    const result = args ? invoke.call(internals, command, args) : invoke.call(internals, command);
    return Promise.resolve(result as T | Promise<T>);
  } catch (e) {
    return Promise.reject(e);
  }
}

let pendingClientLoad: Promise<ClientSettings> | null = null;

export function getClientSettings(): Promise<ClientSettings> {
  if (pendingClientLoad) return pendingClientLoad;
  const request = invokeClient<unknown>('client_get_settings').then((raw) =>
    normalizeClientSettings(raw),
  );
  pendingClientLoad = request;
  const clear = () => {
    if (pendingClientLoad === request) pendingClientLoad = null;
  };
  void request.then(clear, clear);
  return request;
}

export async function setClientSettings(settings: ClientSettings): Promise<ClientSettings> {
  const sent = cloneClientSettings(settings);
  const raw = await invokeClient<unknown>('client_set_settings', { settings: sent });
  if (raw == null) return sent;
  return normalizeClientSettings(raw, sent);
}

export async function checkClientUpdate(): Promise<ClientUpdateCheck> {
  const raw = await invokeClient<unknown>('client_check_update');
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const version = typeof source.version === 'string' ? source.version : undefined;
  const currentVersion =
    typeof source.currentVersion === 'string' ? source.currentVersion : undefined;
  return {
    status: source.status === 'available' ? 'available' : 'up-to-date',
    version,
    currentVersion,
  };
}

export async function setShortcutCapture(active: boolean): Promise<void> {
  await invokeClient<void>('client_set_shortcut_capture', { active });
}
