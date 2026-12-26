// 拆分部署：网页静态前端在 https://ts.xinmouren.cn，网关（HTTP 端点 + WebSocket）独立在
// https://ts.server.xinmouren.cn。所有走网关的地址都从这里拼，别再写死同源相对路径。
//
// 网关源由构建期的 VITE_GATEWAY_ORIGIN 指定（见 client/.env.production）；没配时：
// 生产构建退回下面的默认网关源，开发模式留空走同源（vite.config.ts 的代理）。

const FALLBACK_GATEWAY_ORIGIN = 'https://ts.server.xinmouren.cn';

function resolveGatewayOrigin(): string {
  const raw = (import.meta.env.VITE_GATEWAY_ORIGIN as string | undefined)?.trim();
  if (raw) return raw.replace(/\/+$/, '');
  return import.meta.env.DEV ? '' : FALLBACK_GATEWAY_ORIGIN;
}

/** 网关源（scheme://host[:port]，无尾斜杠）；空串表示同源（本地 dev 的代理模式）。 */
export const GATEWAY_ORIGIN = resolveGatewayOrigin();

/**
 * 把网关的绝对路径（如 '/files/download?...'）拼成完整地址。
 * 已经是完整 URL（如服务器给的 https 横幅）或同源模式下原样返回。
 */
export function gatewayUrl(path: string): string {
  if (!GATEWAY_ORIGIN || !path.startsWith('/')) return path;
  return `${GATEWAY_ORIGIN}${path}`;
}

/** 网关 WebSocket 的地址：网关源换成 ws(s):// + /ws。 */
export function gatewayWsUrl(): string {
  if (GATEWAY_ORIGIN) {
    const u = new URL(GATEWAY_ORIGIN);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = '/ws';
    u.search = '';
    u.hash = '';
    return u.toString();
  }
  // 同源（本地 dev，走 vite 的 /ws 代理）：用当前页面地址推 ws 地址。
  const u = new URL('/ws', location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}
