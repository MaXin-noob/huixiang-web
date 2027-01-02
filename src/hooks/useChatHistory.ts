import type { ChatHandlers } from "./contracts";
import { DEFAULT_POKE_TEXT } from "../protocol";
import { appendLine } from "../chatHistory";

const MAX_CHAT = 300;
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../feedback";
import { GATEWAY_ORIGIN } from "../gatewayOrigin";
import { findChannel, store, type ChatLine } from "../protocol";
import { loadPage, mergeLines, serverKey } from "../chatHistory";
import { notifyPermission, requestNotifyPermission, showMessageNotice } from "../notify";
import { avatarSources } from "../ui";
import type { UseGatewayStateResult } from "./useGateway";
import type { UseRecoveryStateResult } from "./useRecovery";

/** 一次从历史里取多少条：进频道带出最近一屏，往上翻一次加这么多。 */
const HISTORY_PAGE = 30;

type UseChatHistoryDeps =
  Pick<UseGatewayStateResult, "clientDetected" | "stateRef" | "gatewayRef" | "state"> &
  Pick<UseRecoveryStateResult, "recovery" | "recoveryView">;

export function useChatHistory(deps: UseChatHistoryDeps) {
  const {
    clientDetected,
    stateRef,
    gatewayRef,
    state,
    recovery,
    recoveryView,
  } = deps;

  const [chat, setChat] = useState<ChatLine[]>([]);

  // 当前频道的旧消息：进频道、重连时从本地库（必要时再问网关）取出来的一屏，往上翻继续加。
  // 实时消息仍在 chat 里，两者渲染前合并去重。
  const [historyLines, setHistoryLines] = useState<ChatLine[]>([]);

  const [historyMore, setHistoryMore] = useState(false);

  const [historyBusy, setHistoryBusy] = useState(false);

  // 更早的消息本地库一份、网关一份，任一方还有就先允许继续往上翻
  const moreRef = useRef({ local: false, gateway: false });

  // 戳一戳自定义文案：随 clientpoke 发给对方。空串则用网关默认的「戳了你一下」。存本地。
  const [pokeText, setPokeTextState] = useState<string>(() => store.pokeText());

  const setPokeText = useCallback((t: string) => {
    setPokeTextState(t);
    store.setPokeText(t);
  }, []);

  // 桌面通知：有新消息时弹系统通知。开关存本地，但真正的权限在浏览器手里——
  // 存了「开」而权限被撤销时按关处理，免得开关看着是开的却弹不出来。
  // 桌面客户端没有历史偏好时默认开启，并在挂载后自动申请通知权限；浏览器保持默认关闭。
  const [notifyPermissionState, setNotifyPermissionState] = useState<
    NotificationPermission | 'unsupported'
  >(() => notifyPermission());

  const [notifyOn, setNotifyOn] = useState(() => {
    if (notifyPermission() !== 'granted') return false;
    const pref = store.notifyPreference();
    return pref === true || (pref === null && clientDetected);
  });

  const clientNotifyInitRef = useRef<Promise<NotificationPermission | 'unsupported'> | null>(null);

  // 网关回调是长生命周期闭包，读不到最新的 notifyOn，用 ref 兜住
  const notifyOnRef = useRef(notifyOn);

  notifyOnRef.current = notifyOn;

  useEffect(() => {
    if (!clientDetected || store.notifyPreference() === false) return;
    if (notifyPermission() !== 'default') return;
    if (!clientNotifyInitRef.current) {
      clientNotifyInitRef.current = requestNotifyPermission();
    }
    let active = true;
    void clientNotifyInitRef.current.then((p) => {
      if (!active) return;
      setNotifyPermissionState(p);
      if (p === 'granted' && store.notifyPreference() !== false) {
        store.setNotify(true);
        setNotifyOn(true);
      }
    });
    return () => {
      active = false;
    };
  }, [clientDetected]);

  /**
   * 收到别人的消息时弹桌面通知。
   * 规则：私聊一定提醒；频道消息在两种情况下提醒——页面不在前台，或者消息不是
   * 你当前所在频道（你看不到那条聊天）。只有「正盯着当前频道的聊天」才不打扰。
   * 自己的消息、没开开关都不提醒。
   */
  const notifyMessage = useCallback((line: ChatLine) => {
    if (!notifyOnRef.current) return;
    const s = stateRef.current;
    if (!s || line.from === s.ownId) return;
    const hidden = document.visibilityState === 'hidden' || !document.hasFocus();
    const otherChannel = line.mode === 2 && line.channel !== s.ownChannel;
    if (line.mode !== 1 && !hidden && !otherChannel) return;

    const channel = line.channel > 0 ? findChannel(s.tree, line.channel) : null;
    const src = avatarSources(
      { id: line.from, avatar: line.avatar, myTeamSpeakAvatar: line.myTeamSpeakAvatar },
      s.ownId,
      '',
      s.avatarToken ?? '',
    )[0];
    let icon: string | undefined;
    if (src) {
      try {
        icon = new URL(src, GATEWAY_ORIGIN || location.href).href;
      } catch {
        icon = undefined;
      }
    }
    const text = line.text.length > 120 ? `${line.text.slice(0, 120)}…` : line.text;
    showMessageNotice({
      title:
        line.mode === 1
          ? `${line.name} 发来私聊`
          : `${line.name}${channel ? ` · #${channel.display || channel.name}` : ''}`,
      body: text,
      icon,
      tag: line.mode === 1 ? `dm:${line.from}` : `ch:${line.channel}`,
    });
  }, [stateRef]);

  const say = useCallback((text: string) => {
    const s = stateRef.current;
    const g = gatewayRef.current;
    if (!s || recovery.active || !g?.isOpen || !text.trim()) return false;
    g.say(text, s.ownChannel, 0);
    return true;
  }, [gatewayRef, recovery.active, stateRef]);

  /** 服务器私聊：target 指定某个在线成员，官方客户端（TS5/TS6）收得到。 */
  const sayTo = useCallback((clientId: number, text: string) => {
    const s = stateRef.current;
    if (!s || !text.trim() || clientId <= 0 || gatewayRef.current?.blocked) return;
    gatewayRef.current?.say(text, s.ownChannel, clientId);
  }, [gatewayRef, stateRef]);

  // 开关通知。打开时要走浏览器的权限申请（必须在点击里），拒绝/不支持都给出明确说法。
  const toggleNotify = useCallback(async () => {
    if (notifyOn) {
      store.setNotify(false);
      setNotifyOn(false);
      setNotifyPermissionState(notifyPermission());
      return;
    }
    const p = await requestNotifyPermission();
    setNotifyPermissionState(p);
    if (p === 'granted') {
      store.setNotify(true);
      setNotifyOn(true);
    } else if (p === 'denied') {
      showError(
        clientDetected
          ? '系统通知权限被拒绝，请在 Windows 系统设置中允许回响发送通知后再试'
          : '浏览器拒绝了通知权限，请在地址栏的站点设置里允许通知后再试',
      );
    } else if (p === 'unsupported') {
      showError(
        clientDetected
          ? '当前客户端环境不支持桌面通知'
          : '这个浏览器不支持通知（需要 HTTPS 或 localhost 打开）',
      );
    } else {
      Toast.warning('没有拿到通知权限');
    }
  }, [notifyOn, clientDetected]);

  /**
   * 取一页频道历史：先本地库（快、离线也有），再让网关补一份（换设备、或者本地还没攒到的部分）。
   * before 传 0 表示最近一屏；往上翻时传当前最早一条的时间。
   */
  const loadHistory = useCallback(async (cid: number, before: number) => {
    const s = stateRef.current;
    const generation = recovery.generation;
    if (recovery.active || !s || cid <= 0) return;
    const server = serverKey(s.address);
    if (!server) return;
    setHistoryBusy(true);
    try {
      const page = await loadPage(server, cid, before, HISTORY_PAGE);
      if (generation !== recovery.generation || stateRef.current?.ownChannel !== cid) return;
      const local: ChatLine[] = page.lines.map((l) => ({
        t: 'chat',
        channel: cid,
        mode: 2,
        time: l.time,
        from: l.from,
        name: l.name,
        fromUid: l.uid,
        text: l.text,
        avatar: l.avatar,
        avatarName: l.avatarName,
        myTeamSpeakAvatar: l.myTeamSpeakAvatar,
      }));
      if (local.length) setHistoryLines((prev) => mergeLines(prev, local));
      moreRef.current.local = page.more;
      setHistoryMore(moreRef.current.local || moreRef.current.gateway);
      // 网关那份可能还有本地没有的；它到得晚一点，由 onHistory 合并
      gatewayRef.current?.history(cid, before, HISTORY_PAGE);
    } finally {
      setHistoryBusy(false);
    }
  }, [gatewayRef, recovery.active, recovery.generation, stateRef]);

  // 进频道、重连或换服务器：上一个频道的历史作废，带出这个频道的最近一屏
  const connectedChannel = state?.phase === 'connected' ? state.ownChannel : 0;

  const connectedAddress = state?.phase === 'connected' ? state.address : '';

  useEffect(() => {
    if (recoveryView) return;
    setHistoryLines([]);
    setHistoryMore(false);
    moreRef.current = { local: false, gateway: false };
    if (connectedChannel > 0) void loadHistory(connectedChannel, 0);
  }, [connectedChannel, connectedAddress, loadHistory, recoveryView]);

  /** 滚到顶时往上翻一页。 */
  const loadMoreHistory = useCallback(() => {
    if (historyBusy || !historyMore) return;
    const s = stateRef.current;
    if (!s || s.ownChannel <= 0) return;
    const oldest = historyLines[0];
    void loadHistory(s.ownChannel, oldest ? oldest.time : 0);
  }, [historyBusy, historyMore, stateRef, historyLines, loadHistory]);

  /** 主聊天面板只显示「当前频道」的频道消息；私聊（mode 1）不进这里，只在好友抽屉里按人显示。 */
  const visibleChat = useMemo(() => {
    const live = chat.filter(
      (l) => l.mode === 2 && (!(l.channel > 0) || l.channel === connectedChannel),
    );
    return mergeLines(historyLines.filter(l => l.channel === connectedChannel), live);
  }, [chat, historyLines, connectedChannel]);

  /** 戳一戳某个成员；成功/失败由网关的 onChanOp 回执弹提示。 */
  const poke = useCallback(
    (clientId: number) => gatewayRef.current?.poke(clientId, pokeText.trim()),
    [gatewayRef, pokeText],
  );
  const chatHandlers: ChatHandlers = {
    onChat: (line) => {
          setChat((prev) => [...prev, line].slice(-MAX_CHAT));
          // 频道消息顺手落进本地库：以后进这个频道还能翻回来，哪怕当时不在这个频道
          if (line.mode === 2 && line.channel > 0) {
            const server = serverKey(stateRef.current?.address ?? '');
            if (server) {
              appendLine(server, line.channel, {
                time: line.time,
                from: line.from,
                name: line.name,
                uid: line.fromUid,
                text: line.text,
                avatar: line.avatar,
                avatarName: line.avatarName,
                myTeamSpeakAvatar: line.myTeamSpeakAvatar,
              });
            }
          }
          notifyMessage(line);
        },
    onHistory: (msg) => {
          const s = stateRef.current;
          if (!s || msg.channel !== s.ownChannel) return;
          const server = serverKey(s.address);
          const lines: ChatLine[] = msg.lines.map((l) => ({
            t: 'chat',
            channel: msg.channel,
            mode: 2,
            time: l.time,
            from: l.from,
            name: l.name,
            fromUid: l.uid,
            text: l.text,
            avatar: l.avatar,
            avatarName: l.avatarName,
            myTeamSpeakAvatar: l.myTeamSpeakAvatar,
          }));
          if (lines.length) setHistoryLines((prev) => mergeLines(prev, lines));
          moreRef.current.gateway = msg.more;
          setHistoryMore(moreRef.current.local || msg.more);
          if (server) for (const l of msg.lines) appendLine(server, msg.channel, l);
        },
    onPoke: (p) => {
          const me = stateRef.current?.ownId ?? 0;
          if (p.from && p.from === me) return;
          const who = p.name || '有人';
          // 对方写了自己的文案就把内容带上；默认那句（戳了你一下）不重复显示。
          const custom = (p.msg ?? '').trim();
          const suffix = custom && custom !== DEFAULT_POKE_TEXT ? `：${custom}` : '';
          const title = `${who} 戳了戳你${suffix}`;
          Toast.info(title);
          if (notifyOnRef.current) {
            const hidden = document.visibilityState === 'hidden' || !document.hasFocus();
            if (hidden) showMessageNotice({ title, body: '', tag: `poke:${p.from}` });
          }
        },
  };

  return {
    chatHandlers,
    chat,
    setChat,
    setHistoryLines,
    historyMore,
    setHistoryMore,
    historyBusy,
    moreRef,
    pokeText,
    setPokeText,
    notifyPermissionState,
    notifyOn,
    notifyOnRef,
    notifyMessage,
    say,
    sayTo,
    toggleNotify,
    loadMoreHistory,
    visibleChat,
    poke,
  };
}

export type UseChatHistoryResult = ReturnType<typeof useChatHistory>;
