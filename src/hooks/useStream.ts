import type { StreamHandlers } from "./contracts";

import { useCallback, useEffect, useRef, useState } from "react";
import { showError } from "../feedback";
import { Gateway } from "../gateway";
import { store, type WebLivePublisher } from "../protocol";
import { StreamClient, initialStreamState, type StreamState, type LiveClarity } from "../stream";
import { fetchLiveKitToken, reportLivePublishing } from "../weblive";
import { buildLiveUrl, encodeShare } from "../shareLink";
import type { UseGatewayStateResult } from "./useGateway";
import type { UseRecoveryStateResult } from "./useRecovery";

type UseStreamDeps =
  Pick<UseGatewayStateResult, "lastCreds" | "stateRef" | "gatewayRef" | "state"> &
  Pick<UseRecoveryStateResult, "recovery">;

export function useStream(deps: UseStreamDeps) {
  const {
    lastCreds,
    stateRef,
    gatewayRef,
    state,
    recovery,
  } = deps;

  // 开播时是否自动在频道发一条直播提示（默认开）。同样用 ref 供长生命周期回调读取。
  const [liveNotifyOn, setLiveNotifyOn] = useState(() => store.liveNotify());

  const liveNotifyOnRef = useRef(liveNotifyOn);

  liveNotifyOnRef.current = liveNotifyOn;

  // 最近一次发过开播提示的频道与时间，用于防刷屏、以及停播时判断要不要补一条「已结束」。
  const liveNoticeRef = useRef<{ channel: number; at: number } | null>(null);

  // 从 #live= 深链进来时，待自动加入并观看的目标（频道 + 主播 clientId）。
  const pendingLiveRef = useRef<{ ch: number; from: number } | null>(null);

  const liveJoinTried = useRef(false);

  // 串流：画面是浏览器和对方直连的 WebRTC，网关只管信令
  const [streamState, setStreamState] = useState<StreamState>(initialStreamState);

  // 网页直播（LiveKit）：谁在播由网关广播，随快照带全量列表兜底
  const [webLive, setWebLive] = useState<WebLivePublisher[]>([]);

  const streamRef = useRef<StreamClient | null>(null);

  // 串流出错用一条 toast 报掉，不占画面位置；同一条错误只弹一次
  const lastStreamError = useRef<string | null>(null);

  useEffect(() => {
    const e = streamState.error;
    if (e && e !== lastStreamError.current) showError(e);
    lastStreamError.current = e;
  }, [streamState.error]);

  // 生成当前连接的直播深链：进服凭据 + 「看哪个频道、谁在播」，打开者自动进频道并订阅。
  const makeLiveLink = useCallback(async (channel: number, from: number): Promise<string> => {
    const c = lastCreds.current;
    if (!c.host || channel <= 0 || from <= 0) return '';
    const token = await encodeShare({
      h: c.host,
      p: c.port,
      pw: c.password || undefined,
      t: c.token || undefined,
      live: { ch: channel, from },
      v: 1,
    });
    return buildLiveUrl(token);
  }, [lastCreds]);

  // 开播/下播时在当前频道发一条聊天提示（仅在已连接、开了开关、且同频道 30s 内不重复时发）。
  const announceLive = useCallback(async (active: boolean) => {
    const st = stateRef.current;
    if (!st || st.phase !== 'connected') return;
    const now = Date.now();
    const generation = recovery.generation;
    if (active) {
      const channel = st.ownChannel;
      if (!channel || !liveNotifyOnRef.current) return;
      const prev = liveNoticeRef.current;
      if (prev && prev.channel === channel && now - prev.at < 30_000) return;
      const url = await makeLiveLink(channel, st.ownId);
      if (!url || generation !== recovery.generation) return;
      liveNoticeRef.current = { channel, at: now };
      gatewayRef.current?.say(`📺 我正在网页直播，点此观看：${url}`, channel);
    } else {
      // 停播：只有刚在这个频道发过开播提示（12 小时内）才补一条结束，避免乱发。
      const prev = liveNoticeRef.current;
      if (!prev || !prev.at || now - prev.at > 12 * 60 * 60 * 1000) return;
      gatewayRef.current?.say('📴 网页直播已结束', prev.channel);
      liveNoticeRef.current = null;
    }
  }, [gatewayRef, makeLiveLink, recovery.generation, stateRef]);

  const bindStream = useCallback((g: Gateway) => {
    const generation = recovery.generation;
    streamRef.current = new StreamClient({
      send: (m) => { if (generation === recovery.generation) g.stream(m); },
      onChange: s => { if (generation === recovery.generation) setStreamState(s); },
      log: (m) => console.info('[stream]', m),
      liveKitToken: (publish) => fetchLiveKitToken(stateRef.current?.fileToken ?? '', publish),
      liveKitPublishState: (active) => {
        if (generation !== recovery.generation) return;
        void reportLivePublishing(stateRef.current?.fileToken ?? '', active);
        void announceLive(active);
      },
    });
  }, [announceLive, recovery.generation, stateRef]);

  // 从直播深链进来：连上服务器后自动加入目标频道，进入频道后再订阅该主播的直播。
  useEffect(() => {
    const p = pendingLiveRef.current;
    const st = stateRef.current;
    if (!p || !st || st.phase !== 'connected') return;
    if (st.ownChannel === p.ch) {
      pendingLiveRef.current = null;
      liveJoinTried.current = false;
      void streamRef.current?.watchLiveKit(p.from);
      return;
    }
    // 只尝试进一次，失败就停在自己原来的频道，不做无意义的重试循环
    if (!liveJoinTried.current) {
      liveJoinTried.current = true;
      gatewayRef.current?.join(p.ch);
    }
  }, [gatewayRef, state?.ownChannel, state?.phase, stateRef]);

  // 切换「开播时在聊天通知」。纯本地开关，无需浏览器权限。
  const toggleLiveNotify = useCallback(() => {
    setLiveNotifyOn((v) => {
      const next = !v;
      store.setLiveNotify(next);
      return next;
    });
  }, []);

  const shareScreen = useCallback(() => {
    void streamRef.current?.startScreen();
  }, []);

  const shareLive = useCallback((clarity: LiveClarity) => {
    void streamRef.current?.startLiveKit(clarity);
  }, []);

  const mountVolc = useCallback((el: HTMLElement | null) => {
    streamRef.current?.setVolcContainer(el);
  }, []);

  const stopShare = useCallback(() => streamRef.current?.stopShare(), []);

  // 看谁在播：网页直播走 LiveKit，老的原生客户端走 P2P 信令
  const watchStream = useCallback(
    (clientId: number) => {
      if (webLive.some((p) => p.from === clientId)) void streamRef.current?.watchLiveKit(clientId);
      else streamRef.current?.watch(clientId);
    },
    [webLive],
  );

  const stopWatch = useCallback(() => streamRef.current?.stopWatch(), []);
  const streamHandlers: StreamHandlers = {
    onStream: (e) => streamRef.current?.onEvent(e),
    onWebLive: (e) => {
          // 正在看的那个人下播了：自动收起画面，避免停在「连接失败」上
          if (e.event === 'stopped' && streamRef.current?.watchingClient() === e.from) {
            void streamRef.current?.stopWatch();
          }
          setWebLive((prev) => {
            if (e.event === 'started') {
              const rest = prev.filter((p) => p.from !== e.from);
              return [...rest, { from: e.from, name: e.name ?? `成员 ${e.from}` }];
            }
            return prev.filter((p) => p.from !== e.from);
          });
        },
  };

  return {
    streamHandlers,
    liveNotifyOn,
    liveNoticeRef,
    pendingLiveRef,
    liveJoinTried,
    streamState,
    setStreamState,
    webLive,
    setWebLive,
    streamRef,
    bindStream,
    toggleLiveNotify,
    shareScreen,
    shareLive,
    mountVolc,
    stopShare,
    watchStream,
    stopWatch,
  };
}

export type UseStreamResult = ReturnType<typeof useStream>;
