import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../feedback";
import { Gateway, tokenRequired } from "../gateway";
import { gatewayWsUrl } from "../gatewayOrigin";
import { gatewayWakeText, runGatewayWake, withGatewayTimeout } from "../gatewayWake";
import { appendPingPoint, PING_HISTORY_INTERVAL_MS, PingWindow, type PingPoint, type PingSample } from "../pingStats";
import { accountNickname, DEFAULT_POKE_TEXT, emptyBookmarks, emptyCloud, emptyContacts, effectiveNickname, guestAccount, store, type ChannelCreate, type ChannelPatch, type ChatLine, type ConnectOptions, type FilesMessage, type Member, type PersonDetails, type ServerEvent, type State } from "../protocol";
import { forgetAccount, rememberAccount } from "../account";
import { appendLine, mergeLines, serverKey } from "../chatHistory";
import { initialStreamState } from "../stream";
import { buildShareUrl, decodeShare, encodeShare } from "../shareLink";
import { showMessageNotice } from "../notify";
import { getHuiXiangClient } from "../clientEnv";
import { playJoinCue, playLeaveCue } from "../audio/cues";
import { diffPresence, type PresenceBaseline } from "../presence";
import { idleMicStatus } from "../audio/mic-processing.ts";
import { type PresenceNotice } from "../components/channel/PresenceToasts";
import type { UseRecoveryStateResult } from "./useRecovery";
import type { UseStreamResult } from "./useStream";
import type { UseVoiceResult } from "./useVoice";
import type { UseChatHistoryResult } from "./useChatHistory";
import type { UseAccountStateResult } from "./useAccount";

const MAX_CHAT = 300;

export function useGatewayState() {

  const clientDetected = useMemo(() => getHuiXiangClient() !== null, []);

  const [tokenNeeded, setTokenNeeded] = useState(false);

  // 口令要求是否已经问过网关。自动恢复登录要等它，否则会拿空口令白连一次。
  const [tokenChecked, setTokenChecked] = useState(false);

  const [token, setToken] = useState(() => store.token());

  const [state, setState] = useState<State | null>(null);

  // 文件区最近一次的目录列表。只留一份：面板关着的时候没人看，多留是浪费
  const [files, setFiles] = useState<FilesMessage | null>(null);

  // 用户资料卡的补充字段：按 clientId 缓存；服务器没给就只显示快照里已有的。
  const [personDetails, setPersonDetails] = useState<Record<number, PersonDetails>>({});

  /** 服务器事件面板：本会话收到的进出/切换事件（最多留 200 条）。 */
  const [serverEvents, setServerEvents] = useState<ServerEvent[]>([]);

  const [connecting, setConnecting] = useState(false);

  const [error, setError] = useState<string | null>(null);

  // 延迟拆成两段：浏览器↔网关、网关↔服务器（TeamSpeak 的 UDP ping）。
  // 每段都按「过去 5 秒的均值 ± 标准差」呈现，对齐 TeamSpeak 官方的 CONNECTION_PING / _DEVIATION。
  const [ping, setPing] = useState<{ gateway: PingSample | null; server: PingSample | null }>({
    gateway: null,
    server: null,
  });

  // 两段各一个 5 秒滑动窗口，把每秒的瞬时探针攒成均值与标准差。
  const gwPingWindow = useRef(new PingWindow(5000));

  const srvPingWindow = useRef(new PingWindow(5000));

  // 总延迟曲线：最近 60 秒、每秒一个采样点（只在两段样本都就绪时记录）。
  const [pingHistory, setPingHistory] = useState<PingPoint[]>([]);

  const pingTotal = useMemo<PingSample | null>(() => {
    if (ping.gateway == null || ping.server == null) return null;
    // 两段串联：均值直接相加；标准差按独立误差合成（σ = √(σ₁² + σ₂²)）。
    return {
      mean: ping.gateway.mean + ping.server.mean,
      std: Math.hypot(ping.gateway.std, ping.server.std),
    };
  }, [ping]);

  // 频道成员进出提示：上一次的成员基线 + 右下角提示队列。功能始终开启，不提供开关。
  // 网关推的是全量快照，前端 diff 出「我所在频道」的进出，不用改后端。
  const presenceBaseline = useRef<PresenceBaseline | null>(null);

  const [presenceNotices, setPresenceNotices] = useState<PresenceNotice[]>([]);

  const presenceSeq = useRef(0);

  const [sessionKey, setSessionKey] = useState(0);

  const intent = useRef(0);

  const gatewayRef = useRef<Gateway | null>(null);

  // 网关冷启动等待重试：gatewayWakeAttempt 显示「第 n 次」，0 表示没在重试。
  const [gatewayWakeAttempt, setGatewayWakeAttempt] = useState(0);

  const gatewayWakingRef = useRef(false);

  const gatewayWakeSeq = useRef(0);

  const guestConnectRef = useRef(false);

  // 最近一次连接用的凭据，用来生成「分享连接」（只在内存里，不落盘）
  const lastCreds = useRef<{ host: string; port: number; password: string; token: string }>({
    host: '',
    port: 9987,
    password: '',
    token: '',
  });

  // 回调里要读最新状态，不能靠闭包
  const stateRef = useRef<State | null>(null);
  return {
    clientDetected,
    tokenNeeded,
    setTokenNeeded,
    tokenChecked,
    setTokenChecked,
    token,
    setToken,
    state,
    setState,
    files,
    setFiles,
    personDetails,
    setPersonDetails,
    serverEvents,
    setServerEvents,
    connecting,
    setConnecting,
    error,
    setError,
    setPing,
    gwPingWindow,
    srvPingWindow,
    pingHistory,
    setPingHistory,
    pingTotal,
    presenceBaseline,
    presenceNotices,
    setPresenceNotices,
    presenceSeq,
    sessionKey,
    setSessionKey,
    intent,
    gatewayRef,
    gatewayWakeAttempt,
    setGatewayWakeAttempt,
    gatewayWakingRef,
    gatewayWakeSeq,
    guestConnectRef,
    lastCreds,
    stateRef,
  };
}

export type UseGatewayStateResult = ReturnType<typeof useGatewayState>;

type UseGatewayDeps =
  Pick<UseGatewayStateResult, "stateRef" | "gwPingWindow" | "srvPingWindow" | "setPingHistory" | "setTokenNeeded" | "setTokenChecked" | "gatewayRef" | "guestConnectRef" | "setError" | "presenceBaseline" | "setState" | "setPersonDetails" | "setConnecting" | "setPing" | "presenceSeq" | "setPresenceNotices" | "setFiles" | "setServerEvents" | "gatewayWakingRef" | "gatewayWakeSeq" | "setGatewayWakeAttempt" | "tokenChecked" | "tokenNeeded" | "token" | "intent" | "lastCreds" | "setSessionKey" | "setToken"> &
  Pick<UseRecoveryStateResult, "recovery"> &
  Pick<UseStreamResult, "streamRef" | "setWebLive" | "setStreamState" | "bindStream" | "liveJoinTried" | "pendingLiveRef"> &
  Pick<UseVoiceResult, "disposeVoice" | "micRef" | "playerRef" | "outputGainRef" | "manualMuted" | "autoMicEnabledRef" | "restoreMicStateRef" | "startMic" | "talking" | "micOp" | "micSequence" | "micWantedRef" | "micSwitchRef" | "pendingGainUnmuteRef" | "micVolumeMutedRef" | "setMicOn" | "setMicLevel" | "setPttHeld" | "setMicStatus" | "micProcessingRef" | "ensurePlayer"> &
  Pick<UseChatHistoryResult, "setChat" | "notifyMessage" | "setHistoryLines" | "moreRef" | "setHistoryMore" | "notifyOnRef"> &
  Pick<UseAccountStateResult, "setAccount" | "setBookmarks" | "setFriends" | "setCloud" | "setCloudChat" | "setCloudNotice" | "account">;

export function useGateway(deps: UseGatewayDeps) {
  const {
    stateRef,
    gwPingWindow,
    srvPingWindow,
    setPingHistory,
    setTokenNeeded,
    setTokenChecked,
    gatewayRef,
    guestConnectRef,
    setError,
    presenceBaseline,
    setState,
    setPersonDetails,
    setConnecting,
    setPing,
    presenceSeq,
    setPresenceNotices,
    setFiles,
    setServerEvents,
    gatewayWakingRef,
    gatewayWakeSeq,
    setGatewayWakeAttempt,
    tokenChecked,
    tokenNeeded,
    token,
    intent,
    lastCreds,
    setSessionKey,
    setToken,
    recovery,
    streamRef,
    setWebLive,
    setStreamState,
    bindStream,
    liveJoinTried,
    pendingLiveRef,
    disposeVoice,
    micRef,
    playerRef,
    outputGainRef,
    manualMuted,
    autoMicEnabledRef,
    restoreMicStateRef,
    startMic,
    talking,
    micOp,
    micSequence,
    micWantedRef,
    micSwitchRef,
    pendingGainUnmuteRef,
    micVolumeMutedRef,
    setMicOn,
    setMicLevel,
    setPttHeld,
    setMicStatus,
    micProcessingRef,
    ensurePlayer,
    setChat,
    notifyMessage,
    setHistoryLines,
    moreRef,
    setHistoryMore,
    notifyOnRef,
    setAccount,
    setBookmarks,
    setFriends,
    setCloud,
    setCloudChat,
    setCloudNotice,
    account,
  } = deps;

  // 总延迟曲线：连接稳定后每秒记录一次 gateway.mean + server.mean，保留最近 60 秒。
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (stateRef.current?.phase !== 'connected') return;
      const gateway = gwPingWindow.current.snapshot();
      const server = srvPingWindow.current.snapshot();
      if (!gateway || !server) return;
      const now = Date.now();
      setPingHistory((prev) =>
        appendPingPoint(prev, { t: now, ms: Math.max(0, gateway.mean + server.mean) }),
      );
    }, PING_HISTORY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [gwPingWindow, setPingHistory, srvPingWindow, stateRef]);

  useEffect(() => {
    void tokenRequired()
      .then(setTokenNeeded)
      .finally(() => setTokenChecked(true));
  }, [setTokenChecked, setTokenNeeded]);

  // 离开页面时把连接和麦克风都收掉，别让服务端留着一条僵尸会话
  useEffect(() => {
    return () => {
      recovery.reset();
      streamRef.current?.reset();
      disposeVoice();
      gatewayRef.current?.close();
      gatewayRef.current = null;
    };
  }, [disposeVoice, gatewayRef, recovery, streamRef]);

  /**
   * 一条 WebSocket 同时承载账号和语音连接。离开服务器时只断开 TeamSpeak，不关它——账号会话就活在这条连接
   * 里，关掉等于退出登录。刷新或关页才由浏览器收掉。
   */
  const openGateway = useCallback(
    async (useToken: string, timeoutMs?: number): Promise<Gateway> => {
      const waitOpen = (g: Gateway): Promise<void> =>
        timeoutMs === undefined ? g.open() : withGatewayTimeout(g.open(), timeoutMs);
      const existing = gatewayRef.current;
      if (existing) {
        try {
          await waitOpen(existing);
          return existing;
        } catch (e) {
          if (gatewayRef.current === existing) gatewayRef.current = null;
          // 重试要清掉失败连接：主动 close 掉的这条，onClose 不再当断线处理。
          try {
            existing.close();
          } catch {
            /* 已经关掉了 */
          }
          throw e;
        }
      }
      let self: Gateway | null = null;
      const g = new Gateway(gatewayWsUrl(), useToken, {
        onIdentity: (v) => {
          if (gatewayRef.current !== self) return;
          if (recovery.options) recovery.options.identity = v;
          if (guestConnectRef.current) store.setGuestIdentity(v);
          else store.setIdentity(v);
        },
        onState: (s) => {
          if (!self || self !== gatewayRef.current || !recovery.options || recovery.snapshot(s)) return;
          if (s.phase === 'idle' && !s.error && !s.disconnect && !stateRef.current) return;
          if (s.phase === 'connected') {
            self.lastServerReply = Date.now();
            recovery.confirm(s, self.account);
          }
          if (s.phase === 'idle' && recovery.lost(self.lastServerReply || Date.now(),
            s.disconnect?.retryable ? undefined : s.error || '连接已结束，请手动重连')) return;
          // 离开服务器后网关还会补推一帧 phase=idle 的快照。若照单全收，前端会停在一个空的服务器页，
          // 得再点一次才回登录页——所以 idle 一律当作「已离开」，直接回连接页（错误照常显示）。
          if (s.phase === 'idle') {
            if (s.error) setError(s.error);
            presenceBaseline.current = null;
            stateRef.current = null;
            setState(null);
            setWebLive([]);
            setPersonDetails({});
            setConnecting(false);
            srvPingWindow.current.reset();
            setPing((p) => (p.server == null ? p : { ...p, server: null }));
            setPingHistory([]);
            return;
          }
          const prevPhase = stateRef.current?.phase;
          let st = s;
          // 进服/重连时：麦克风在没有本地采集前先按闭麦（交由 startMic 恢复），
          // 扬声器静音只看当前保存的音量是否为 0，不沿用上次离开时的开关。
          if (s.phase === 'connected' && prevPhase !== 'connected') {
            // 麦克风：本地采集没起来前一律先按闭麦，真正开麦由下面 startMic 成功后翻成不静音
            const wantInputMuted = micRef.current ? s.inputMuted : true;
            // 输出静音只由「扬声器音量是否为 0」决定，不再沿用上次离开时的静音开关，
            // 否则一旦上次是静音、这次一进来就听不到别人，还得手动动一下音量才恢复。
            const wantOutputMuted = outputGainRef.current === 0;
            st = { ...st, inputMuted: wantInputMuted, outputMuted: wantOutputMuted };
          }
          // 频道成员进出提示：拿这一份快照跟上一份「我所在频道」的成员比。
          // 首次快照、或我自己换了频道时只重置基线、不报（diffPresence 内部处理）。
          if (st.phase === 'connected') {
            const delta = diffPresence(presenceBaseline.current, st.tree, st.ownChannel, st.ownId);
            presenceBaseline.current = delta.baseline;
            if (delta.joins.length || delta.leaves.length) {
              const summarize = (names: string[]) =>
                names.length <= 3
                  ? names.join('、')
                  : `${names.slice(0, 3).join('、')} 等 ${names.length} 人`;
              const push = (text: string, kind: 'join' | 'leave') => {
                const id = ++presenceSeq.current;
                setPresenceNotices((prev) => [...prev.slice(-3), { id, text, kind }]);
                window.setTimeout(() => {
                  setPresenceNotices((prev) => prev.filter((x) => x.id !== id));
                }, 3600);
              };
              if (delta.joins.length) {
                push(`${summarize(delta.joins)} 进入了频道`, 'join');
                playJoinCue();
              }
              if (delta.leaves.length) {
                push(`${summarize(delta.leaves)} 离开了频道`, 'leave');
                playLeaveCue();
              }
            }
          } else {
            presenceBaseline.current = null;
          }
          stateRef.current = st;
          setState(st);
          setWebLive(st.webLive ?? []);
          if (st.phase === 'connected') {
            setConnecting(false);
            if (st.address) store.addRecent(st.address);
            if (prevPhase !== 'connected') {
              // 扬声器静音先在本地播放器上落实，再把输入/输出静音都报给服务器（官方客户端据此显示图标）
              playerRef.current?.setMuted(st.outputMuted);
              gatewayRef.current?.setMuted(st.inputMuted, st.outputMuted);
              // 仅当「允许自动开麦」与「进服时恢复上次开麦状态」都开启，才按上次状态静默恢复；
              // 手动点麦克风走 toggleInput → startMic(false)，不受这两个开关影响。
              if (
                !manualMuted.current && autoMicEnabledRef.current &&
                restoreMicStateRef.current &&
                !micRef.current
              ) {
                const pref = store.mutePref();
                if (pref && !pref.inputMuted) void startMic(true);
              }
            }
          } else {
            // 已经不在语音连接里了，服务器那半段延迟作废；网关那半段还活着
            srvPingWindow.current.reset();
            setPing((p) => (p.server == null ? p : { ...p, server: null }));
            setPingHistory([]);
          }
          if (s.error) setError(s.error);
        },
        onRoundTrip: (ms) => {
          const sample = gwPingWindow.current.add(ms);
          setPing((p) => ({ ...p, gateway: sample }));
        },
        onServerPing: (ms) => {
          const sample = srvPingWindow.current.add(ms);
          setPing((p) => ({ ...p, server: sample }));
        },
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
        // 网关补回来的历史：只认当前频道，合并进历史那份（本地已经有的会去重）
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
        onFiles: setFiles,
        onAccount: (s) => {
          if (gatewayRef.current !== self) return;
          setAccount(s);
          // 记住的登录已经失效（过期或被别的设备撤销）：顺手删掉 cookie，别每次开页都白试一次。
          if (s.phase === 'guest' && s.error === 'MYTS_103') void forgetAccount();
        },
        onRemember: (resume) => void rememberAccount(resume),
        onBookmarks: setBookmarks,
        onContacts: setFriends,
        onCloud: setCloud,
        onCloudChat: (msg) => {
          setCloudChat(msg);
          setCloudNotice(msg.errorText ?? null);
        },
        onCloudMessage: (e) => {
          setCloudChat((prev) =>
            prev && prev.roomId === e.roomId
              ? { ...prev, messages: [...prev.messages, e.message] }
              : prev,
          );
        },
        onCloudSend: (s) => setCloudNotice(s.ok ? null : s.errorText ?? '发送失败'),
        onVoice: (codec, clientId, opus) => {
          // 空帧是「说完了」：立刻熄灯，不用等超时。非空帧交给播放器按实际音量判断
          if (opus.length === 0) talking.quiet(clientId);
          playerRef.current?.play(clientId, codec, opus);
        },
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
        onChanOp: (r) => {
          if (r.ok) Toast.success(`${r.label}成功`);
          else showError(`${r.label}失败：${r.error ?? '未知错误'}`);
        },
        onPerson: (p) => setPersonDetails((prev) => ({ ...prev, [p.id]: p })),
        // 服务器事件：实时追加；打开面板时网关会补一份本会话历史，直接替换。
        onServerEvents: (items) => setServerEvents(items.slice(-200)),
        onServerEvent: (e) => setServerEvents((prev) => [...prev, e].slice(-200)),
        // 有人戳了戳我：弹一条提示；页面不在前台时再补一条桌面通知（跟聊天消息同一套开关）。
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
        onClose: (code) => {
          if (!self || self !== gatewayRef.current) return;
          gatewayRef.current = null;
          if (recovery.lost(self.lastReply, code === 1008 ? '网关访问口令不正确' : undefined)) {
            setAccount(guestAccount());
            setBookmarks(emptyBookmarks());
            setFriends(emptyContacts());
            setCloud(emptyCloud());
            setCloudChat(null);
            setCloudNotice(null);
            return;
          }
          // 网关冷启动重试期间的失败连接，由 openGatewayWithWake 继续处理，不按断线报错。
          if (gatewayWakingRef.current && code !== 1008) return;
          // 掉线/关页前记一笔开关，重连后恢复
          {
            const s = stateRef.current;
            if (s) store.setMutePref(s.inputMuted, s.outputMuted);
          }
          gatewayRef.current = null;
          stateRef.current = null;
          streamRef.current?.reset();
          setConnecting(false);
          talking.reset();
          setState(null);
          setWebLive([]);
          setChat([]);
          setFiles(null);
          setPersonDetails({});
          gwPingWindow.current.reset();
          srvPingWindow.current.reset();
          setPing({ gateway: null, server: null });
          setPingHistory([]);
          setAccount(guestAccount());
          setBookmarks(emptyBookmarks());
          setFriends(emptyContacts());
          setCloud(emptyCloud());
          setCloudChat(null);
          setCloudNotice(null);
          if (code === 1008) setError('网关访问口令不正确，请核对后重试');
          else if (code !== 1000 && code !== 1005 && code !== 1001) setError('与网关的连接已断开（可能网关无响应），请刷新页面重试');
        },
      });
      self = g;
      g.blocked = recovery.active;
      gatewayRef.current = g;
      try {
        await waitOpen(g);
        return g;
      } catch (e) {
        if (gatewayRef.current === g) gatewayRef.current = null;
        try {
          g.close();
        } catch {
          /* 已经关掉了 */
        }
        throw e;
      }
    },
    [gatewayRef, setFiles, setBookmarks, setFriends, setCloud, recovery, guestConnectRef, stateRef, setState, setWebLive, setError, presenceBaseline, setPersonDetails, setConnecting, srvPingWindow, setPing, setPingHistory, micRef, outputGainRef, presenceSeq, setPresenceNotices, playerRef, manualMuted, autoMicEnabledRef, restoreMicStateRef, startMic, gwPingWindow, setChat, notifyMessage, setHistoryLines, moreRef, setHistoryMore, setAccount, setCloudChat, setCloudNotice, talking, streamRef, setServerEvents, notifyOnRef, gatewayWakingRef],
  );

  // 点登录 / 游客登录时给网关冷启动留窗口：open 失败或 15 秒没反应就隔 2.5 秒重开一次，
  // 总窗口 90 秒。网关被叫醒后直接返回原来的 Gateway，登录流程接着往下走。
  const openGatewayWithWake = useCallback(
    async (useToken: string): Promise<Gateway> => {
      const seq = ++gatewayWakeSeq.current;
      gatewayWakingRef.current = true;
      setGatewayWakeAttempt(0);
      try {
        return await runGatewayWake<Gateway>({
          attempt: (timeoutMs) => openGateway(useToken, timeoutMs),
          onRetry: (n) => {
            if (gatewayWakeSeq.current !== seq) return;
            setGatewayWakeAttempt(n);
            Toast.info({ id: 'gateway-wake', content: gatewayWakeText(n), duration: 0 });
          },
          isCancelled: () => gatewayWakeSeq.current !== seq,
        });
      } finally {
        if (gatewayWakeSeq.current === seq) {
          gatewayWakingRef.current = false;
          setGatewayWakeAttempt(0);
          Toast.close('gateway-wake');
        }
      }
    },
    [gatewayWakeSeq, gatewayWakingRef, openGateway, setGatewayWakeAttempt],
  );

  // 页面一打开就把网关连上：浏览器若还带着「记住我」cookie，网关会在这条连接上恢复账号登录，
  // 不用等用户点连接。口令必需的部署里，没填口令就不试，免得白挨一次 1008 拒绝。
  const booted = useRef(false);

  useEffect(() => {
    if (!tokenChecked || booted.current) return;
    if (tokenNeeded && !token.trim()) return;
    booted.current = true;
    void openGateway(tokenNeeded ? token : '').catch(() => {
      /* 自动恢复失败不该打扰用户：手动点连接时还会再试一次 */
    });
  }, [tokenChecked, tokenNeeded, token, openGateway]);

  const disconnect = useCallback(() => {
    intent.current++;
    recovery.reset();
    micOp.current++;
    micSequence.current++;
    micWantedRef.current = false;
    micSwitchRef.current = null;
    pendingGainUnmuteRef.current = null;
    micVolumeMutedRef.current = false;
    lastCreds.current = { host: '', port: 9987, password: '', token: '' };
    if (gatewayRef.current) gatewayRef.current.blocked = false;
    // 断开前记一笔当前的麦克风/扬声器开关，短暂退出再进来能恢复
    {
      const s = stateRef.current;
      if (s) store.setMutePref(s.inputMuted, s.outputMuted);
    }
    talking.reset();
    streamRef.current?.reset();
    streamRef.current = null;
    setStreamState(initialStreamState);
    setWebLive([]);
    micRef.current?.stop();
    micRef.current = null;
    setMicOn(false);
    setMicLevel(0);
    setPttHeld(false);
    setMicStatus(idleMicStatus(micProcessingRef.current.noiseMode));
    // 只发 leave；WebSocket 留着，账号和云书签不用重新登录
    gatewayRef.current?.leave();
    presenceBaseline.current = null;
    stateRef.current = null;
    setState(null);
    setChat([]);
    setFiles(null);
    setPersonDetails({});
    gwPingWindow.current.reset();
    srvPingWindow.current.reset();
    setPing({ gateway: null, server: null });
    setPingHistory([]);
    setConnecting(false);
  }, [intent, recovery, micOp, micSequence, micWantedRef, micSwitchRef, pendingGainUnmuteRef, micVolumeMutedRef, lastCreds, gatewayRef, talking, streamRef, setStreamState, setWebLive, micRef, setMicOn, setMicLevel, setPttHeld, setMicStatus, micProcessingRef, presenceBaseline, stateRef, setState, setChat, setFiles, setPersonDetails, gwPingWindow, srvPingWindow, setPing, setPingHistory, setConnecting]);

  const doConnect = useCallback(
    async (opts: ConnectOptions, useToken: string, muted = false) => {
      if (stateRef.current || recovery.active) disconnect();
      else recovery.reset();
      manualMuted.current = muted;
      recovery.options = { ...opts };
      const generation = recovery.generation;
      setSessionKey(generation);
      lastCreds.current = { host: opts.host, port: opts.port, password: opts.password ?? '', token: useToken };
      guestConnectRef.current = !!opts.guest;
      setError(null);
      setConnecting(true);
      talking.reset();
      gwPingWindow.current.reset();
      srvPingWindow.current.reset();
      setPing({ gateway: null, server: null });
      setPingHistory([]);
      setChat([]);
      try {
        ensurePlayer();
        const g = await openGatewayWithWake(useToken);
        if (generation !== recovery.generation) return;
        streamRef.current?.reset();
        bindStream(g);
        g.connect(opts);
      } catch (e) {
        if (generation !== recovery.generation) return;
        setConnecting(false);
        // 1008（网关口令不对）已由 onClose 统一报错，这里不再重复；其余（如连不上网关）补一条
        if ((e as { code?: number })?.code !== 1008) {
          setError((prev) => prev ?? (e instanceof Error ? e.message : String(e)));
        }
      }
    },
    [stateRef, recovery, disconnect, manualMuted, setSessionKey, lastCreds, guestConnectRef, setError, setConnecting, talking, gwPingWindow, srvPingWindow, setPing, setPingHistory, setChat, ensurePlayer, openGatewayWithWake, streamRef, bindStream],
  );

  const connect = useCallback(
    async (opts: ConnectOptions) => {
      const request = ++intent.current;
      if (tokenNeeded) store.setToken(token);
      // 游客登录始终用用户自己填的昵称，哪怕已登录 myTeamSpeak；账号登录在已登录时强制用账号名。
      // 只有真正用的是用户自己的昵称才写回本地，免得账号名覆盖掉 huixiang.nickname
      const nickname = opts.guest ? opts.nickname : effectiveNickname(account, opts.nickname);
      if (opts.guest || !accountNickname(account)) store.setNickname(opts.nickname);
      // 游客就是游客：进服前彻底退出账号（删掉记住登录的 cookie、让网关丢弃账号会话），
      // 并使用与账号分开的游客身份，避免服务器把游客认成已登录账号。
      if (opts.guest) {
        await forgetAccount();
        if (request !== intent.current) return;
        gatewayRef.current?.accountLogout();
      }
      const identity = opts.guest ? store.guestIdentity() : store.identity();
      void doConnect({ ...opts, nickname, identity }, tokenNeeded ? token : '');
    },
    [account, doConnect, gatewayRef, intent, token, tokenNeeded],
  );

  // 生成分享连接：把当前连接的地址/端口/服务器密码/网关口令加密进 #join=
  const makeShareLink = useCallback(async (): Promise<string> => {
    const c = lastCreds.current;
    if (!c.host) return '';
    const token = await encodeShare({
      h: c.host,
      p: c.port,
      pw: c.password || undefined,
      t: c.token || undefined,
      v: 1,
    });
    return buildShareUrl(token);
  }, [lastCreds]);

  // 打开分享连接时（URL 带 #join=）自动以「匿名用户」身份进服，无需手动填地址/口令；
  // 带 #live= 时是直播深链，进服后还会自动进目标频道并订阅该主播。
  // 关键：不仅首次加载要处理，页内点击聊天里的链接（只改 hash、不刷新）也要能生效，
  // 否则用户点聊天里的直播链接会「没反应」打不开。
  const handleShareLink = useCallback(async (rawHash: string) => {
    const m = rawHash.match(/^#(join|live)=(.+)$/);
    if (!m) return;
    const clearHash = () => window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const request = ++intent.current;
    const payload = await decodeShare(m[2]);
    if (request !== intent.current) return;
    if (!payload) {
      setError('分享连接无效或已损坏');
      clearHash();
      return;
    }
    // 已经在同一服务器里：不要重连、也不要把已登录账号踢成游客，直接切到目标频道/直播。
    const st = stateRef.current;
    const currentHost = (lastCreds.current.host || '').toLowerCase();
    if (payload.live && st && st.phase === 'connected' && currentHost && currentHost === payload.h.toLowerCase() && lastCreds.current.port === payload.p) {
      liveJoinTried.current = false;
      if (st.ownChannel === payload.live.ch) {
        void streamRef.current?.watchLiveKit(payload.live.from);
      } else {
        pendingLiveRef.current = { ch: payload.live.ch, from: payload.live.from };
        recovery.join(payload.live.ch, '');
      }
      clearHash();
      return;
    }
    // 否则按分享链接走「匿名进服」流程。
    if (tokenNeeded) {
      if (!payload.t) {
        setError('分享连接缺少网关口令，无法进入');
        clearHash();
        return;
      }
      store.setToken(payload.t);
      setToken(payload.t);
    }
    if (payload.live) {
      pendingLiveRef.current = { ch: payload.live.ch, from: payload.live.from };
      liveJoinTried.current = false;
    }
    clearHash();
    if (recovery.active) recovery.stop();
    await forgetAccount();
    if (request !== intent.current) return;
    gatewayRef.current?.accountLogout();
    // 身份置空 => 交给服务器为「这一次连接」生成全新身份，天然每标签唯一，
    // 不会因为共享 localStorage 的游客身份而在多标签间触发「too many clones」。
    void doConnect(
      {
        host: payload.h,
        port: payload.p,
        nickname: '匿名用户',
        password: payload.pw ?? '',
        identity: null,
        guest: true,
      },
      tokenNeeded ? payload.t ?? '' : '',
    );
  }, [intent, stateRef, lastCreds, tokenNeeded, recovery, gatewayRef, doConnect, setError, liveJoinTried, streamRef, pendingLiveRef, setToken]);

  useEffect(() => {
    if (!tokenChecked) return;
    void handleShareLink(window.location.hash);
    const onHash = () => { void handleShareLink(window.location.hash); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [tokenChecked, handleShareLink]);

  /** 修改自己的服务器昵称；本地记住新名字，服务器更新后经 state 推回。 */
  const rename = useCallback((name: string) => {
    const n = name.trim();
    if (!n) return;
    store.setNickname(n);
    gatewayRef.current?.rename(n);
  }, [gatewayRef]);

  /** 要一层目录的文件列表；答案从 onFiles 回来。 */
  const listFiles = useCallback((cid: number, path: string) => {
    gatewayRef.current?.listFiles(cid, path);
  }, [gatewayRef]);

  /** 暂离：不本地记状态，交给服务器，确认后经 state 的 away 推回。 */
  const toggleAway = useCallback((next: boolean) => {
    const s = stateRef.current;
    // 没连上服务器时点暂离不会生效，明确提示，避免"点了没反应"。
    if (!s || s.phase !== 'connected') {
      Toast.warning('还没连上服务器，暂离暂时用不了');
      return;
    }
    if (s.away === next) return;
    gatewayRef.current?.setAway(next, s.awayMessage ?? '');
    Toast.success(next ? '已设为暂离' : '已取消暂离');
  }, [gatewayRef, stateRef]);

  const setAwayMessage = useCallback((message: string) => {
    const s = stateRef.current;
    // 未暂离时也可先保存离开消息：服务器会存下 client_away_message，之后暂离生效。
    gatewayRef.current?.setAway(s?.away ?? false, message);
  }, [gatewayRef, stateRef]);

  // 频道管理：动作都通过网关连接发出去；结果从 onChanOp 以 Toast 提示
  const createChannel = useCallback((patch: ChannelCreate) => gatewayRef.current?.createChannel(patch), [gatewayRef]);

  const editChannel = useCallback((cid: number, patch: ChannelPatch) => gatewayRef.current?.editChannel(cid, patch), [gatewayRef]);

  const deleteChannel = useCallback((cid: number) => gatewayRef.current?.deleteChannel(cid), [gatewayRef]);

  const kickMember = useCallback(
    (member: Member, reason: string) => gatewayRef.current?.kickClient(member.id, false, reason),
    [gatewayRef],
  );

  const kickFromChannel = useCallback(
    (member: Member, reason: string) => gatewayRef.current?.kickClient(member.id, true, reason),
    [gatewayRef],
  );

  const banMember = useCallback(
    (member: Member, seconds: number, reason: string) => gatewayRef.current?.banClient(member.id, seconds, reason),
    [gatewayRef],
  );

  // 资料卡：向服务器补问某人的公开字段（答案从 onPerson 回来并缓存）
  const requestPerson = useCallback((clientId: number) => gatewayRef.current?.requestPerson(clientId), [gatewayRef]);

  // 服务器事件面板：打开时向网关要一份本会话的历史事件
  const requestServerEvents = useCallback(() => gatewayRef.current?.requestServerEvents(), [gatewayRef]);
  return {
    openGateway,
    openGatewayWithWake,
    disconnect,
    doConnect,
    connect,
    makeShareLink,
    rename,
    listFiles,
    toggleAway,
    setAwayMessage,
    createChannel,
    editChannel,
    deleteChannel,
    kickMember,
    kickFromChannel,
    banMember,
    requestPerson,
    requestServerEvents,
  };
}

export type UseGatewayResult = ReturnType<typeof useGateway>;
