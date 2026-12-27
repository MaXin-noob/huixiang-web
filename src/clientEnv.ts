/**
 * 桌面客户端注入的运行时标记。
 * 客户端会在页面初始化脚本里注入：
 *   window.__HUIXIANG_CLIENT__ = { version: '1.2.3', platform: 'windows' }
 * 浏览器访问时这个标记不存在。
 */
export interface HuiXiangClientInfo {
  version?: string;
  platform?: string;
}

declare global {
  interface Window {
    __HUIXIANG_CLIENT__?: unknown;
  }
}

export function getHuiXiangClient(): HuiXiangClientInfo | null {
  if (typeof window === 'undefined') return null;
  const raw = window.__HUIXIANG_CLIENT__;
  if (!raw || typeof raw !== 'object') return null;
  const info = raw as Record<string, unknown>;
  return {
    version: typeof info.version === 'string' ? info.version : undefined,
    platform: typeof info.platform === 'string' ? info.platform : undefined,
  };
}

export function isHuiXiangClient(): boolean {
  return getHuiXiangClient() !== null;
}

export function clientPlatformLabel(platform?: string): string {
  if (!platform) return '';
  const p = platform.toLowerCase();
  if (p === 'windows') return 'Windows';
  if (p === 'darwin' || p === 'macos') return 'macOS';
  if (p === 'linux') return 'Linux';
  return platform;
}
