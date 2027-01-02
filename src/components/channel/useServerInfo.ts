import type { PingSample } from "../../pingStats";
import { findMember, type State } from "../../protocol";
import { gatewayUrl } from "../../gatewayOrigin";

interface Deps {
  state: State;
  pingTotal: PingSample | null;
}

export function useServerInfo({
  state,
  pingTotal,
}: Deps) {


  const info = state.server ?? null;

  // virtualserver_clientsonline 会把 serverquery 查询客户端也算进去；
  // 页面上只统计真实用户客户端（client_type=0），避免“只有 1 人却显示 2”。
  const online = state.clientCount > 0 ? state.clientCount : (info?.clientsOnline ?? 0);

  const maxClients = info?.maxClients ?? null;

  const uptimeSec =
    info?.uptime != null && info?.receivedAt != null
      ? info.uptime + Math.max(0, Math.floor((Date.now() - info.receivedAt) / 1000))
      : null;

  const createdAt = info?.createdAt ? new Date(info.createdAt * 1000).toLocaleDateString('zh-CN') : null;

  // 两段延迟由 App 合成为总延迟（均值相加、标准差 hypot）。
  // 这里只显示总延迟与实时曲线；每段明细不再展示。
  const fmtPing = (s: PingSample | null) =>
    s != null ? `${Math.round(s.mean)} ms ±${s.std.toFixed(1)}` : '—';

  const latency = pingTotal != null ? `延迟 ${fmtPing(pingTotal)}` : '延迟 —';

  // 连接质量分档：给面板的状态徽标着色（对齐官方视觉）。
  const pingTone = (s: PingSample | null) =>
    s == null ? 'none' : s.mean < 80 ? 'good' : s.mean < 150 ? 'ok' : 'bad';

  const toneText: Record<string, string> = { good: '良好', ok: '一般', bad: '较差', none: '—' };

  const toneTag: Record<string, 'green' | 'orange' | 'red' | 'grey'> = {
    good: 'green',
    ok: 'orange',
    bad: 'red',
    none: 'grey',
  };

  const banner = info?.bannerUrl ? gatewayUrl(info.bannerUrl) : null;


  const ownMember = findMember(state.tree, state.ownId);
  return {
    banner,
    info,
    ownMember,
    online,
    maxClients,
    toneTag,
    pingTone,
    toneText,
    fmtPing,
    latency,
    uptimeSec,
    createdAt,
  };
}
