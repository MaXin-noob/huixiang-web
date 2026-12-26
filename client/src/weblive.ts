// Web-only 直播的两次 HTTP 调用。
//
// 媒体完全走 SFU（LiveKit 或火山引擎，由网关的 LIVE_PROVIDER 决定），网关只负责：
//   · 签一个只能进「本频道房间」的 token（主播可发布，观众只订阅）；
//   · 收下主播的「开始/停止推流」通知，再广播给同频道的其他网页。
//
// 这两个请求都用 X-File-Token 认会话 —— 和频道文件区是同一个令牌，浏览器本来就拿着。

import { gatewayUrl } from './gatewayOrigin';

/** 当前生效的直播厂商。 */
export type LiveProviderName = 'livekit' | 'volcengine';

export interface LiveKitTokenResult {
  ok: boolean;
  /** 网关选了哪家厂商，前端据此用 livekit-client 还是 @volcengine/rtc。 */
  provider?: LiveProviderName;
  /** LiveKit 用：浏览器要连的 wss 地址。 */
  url?: string;
  /** 火山引擎用：建引擎的 AppID。 */
  appId?: string;
  /** 火山引擎用：进房要带的 roomId 与 userId（必须与签名时一致）。 */
  room?: string;
  userId?: string;
  token?: string;
  error?: string;
}

/** 向网关要一个进房 token。[publish] 为 true 时是主播（可发布），false 是观众。 */
export async function fetchLiveKitToken(fileToken: string, publish: boolean): Promise<LiveKitTokenResult> {
  try {
    const res = await fetch(gatewayUrl('/rtc/token'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-File-Token': fileToken },
      credentials: 'include',
      body: JSON.stringify({ publish }),
    });
    let data: {
      ok?: boolean;
      provider?: LiveProviderName;
      url?: string;
      appId?: string;
      room?: string;
      userId?: string;
      token?: string;
      error?: string;
    } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      // 网关没按 JSON 回（多半是反代把请求吞了），下面按状态码兜底
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error ?? `直播令牌获取失败（${res.status}）` };
    }
    return {
      ok: true,
      provider: data.provider,
      url: data.url,
      appId: data.appId,
      room: data.room,
      userId: data.userId,
      token: data.token,
    };
  } catch (e) {
    return { ok: false, error: `连不上网关：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 告诉网关「我开始/停止推流了」，好让同频道的人看到「直播中」。失败不打断画面。 */
export async function reportLivePublishing(fileToken: string, active: boolean): Promise<void> {
  try {
    await fetch(gatewayUrl('/rtc/state'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-File-Token': fileToken },
      credentials: 'include',
      body: JSON.stringify({ publish: true, active }),
    });
  } catch {
    // 只是状态广播，失败了最多别人晚一点知道
  }
}
