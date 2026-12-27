import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import { showError } from './feedback';
import { Gateway, tokenRequired } from './gateway';
import { GATEWAY_ORIGIN, gatewayWsUrl } from './gatewayOrigin';
import { gatewayWakeText, runGatewayWake, withGatewayTimeout } from './gatewayWake';
import {
  appendPingPoint,
  PING_HISTORY_INTERVAL_MS,
  PingWindow,
  type PingPoint,
  type PingSample,
} from './pingStats';
import {
  accountNickname,
  DEFAULT_POKE_TEXT,
  eachMember,
  emptyBookmarks,
  emptyCloud,
  emptyContacts,
  effectiveNickname,
  findChannel,
  guestAccount,
  memberKey,
  store,
  type AccountState,
  type BookmarksMessage,
  type ChannelCreate,
  type ChannelPatch,
  type ChatLine,
  type CloudChat,
  type CloudState,
  type ConnectOptions,
  type ContactsMessage,
  type FilesMessage,
  type Friend,
  type Member,
  type MicMode,
  type MicProcessingOptions,
  type PersonDetails,
  type ServerEvent,
  type State,
  type WebLivePublisher,
} from './protocol';
import { forgetAccount, rememberAccount, removeAccountAvatar, uploadAccountAvatar } from './account';
import { appendLine, loadPage, mergeLines, serverKey } from './chatHistory';
import { clampGain, DEFAULT_GAIN } from './audio/gain';
import { TalkingTracker } from './talking';
import { StreamClient, initialStreamState, type StreamState, type LiveClarity } from './stream';
import { fetchLiveKitToken, reportLivePublishing } from './weblive';
import { buildLiveUrl, buildShareUrl, decodeShare, encodeShare } from './shareLink';
import { notifyPermission, notifySupported, requestNotifyPermission, showMessageNotice } from './notify';
import { getHuiXiangClient } from './clientEnv';
import { CLIENT_COMMAND_EVENT, type ClientCommandDetail } from './clientSettings';
import { playJoinCue, playLeaveCue } from './audio/cues';
import { diffPresence, type PresenceBaseline } from './presence';
import { avatarSources } from './ui';
import { VoicePlayer, webCodecsAvailable } from './audio/player';
import { MicSender, micCodecAvailable } from './audio/mic';
import { audioOutputSelectionSupported } from './audio/devices';
import ConnectPage from './components/ConnectPage';
import ServerHome from './components/ServerHome';
import PresenceToasts, { type PresenceNotice } from './components/PresenceToasts';

const MAX_CHAT = 300;

/** 一次从历史里取多少条：进频道带出最近一屏，往上翻一次加这么多。 */
const HISTORY_PAGE = 30;

/** 解码/采集电平超过这条线才算「在说话」，两侧用同一个门槛。 */
const TALK_LEVEL = 0.045;

/**
 * 语音不可用时的提示文案。iOS 上所有浏览器都是 WebKit 内核、换 Chrome/Edge 也没用，
 * 且 Safari 要到 26（iOS 26）才支持 WebCodecs 音频，所以直接说明真实原因和可用做法。
 */
function webCodecsUnsupportedTip(): string {
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    return '这个浏览器不支持 WebCodecs 音频：iOS 需 26 及以上才支持，且 iOS 上所有浏览器（含 Chrome/Edge）都是同一内核、换了也没用。语音暂不可用，文字和频道照常。';
  }
  if (/^((?!chrome|android|crios|fxios).)*safari/i.test(ua)) {
    return '这个浏览器不支持 WebCodecs 音频：Safari 需 26 及以上才支持，旧版请换 Chrome/Edge 94+ 或 Firefox 130+。语音暂不可用，文字和频道照常。';
  }
  return '这个浏览器不支持 WebCodecs 音频，请用 Chrome/Edge 94+ 或 Firefox 130+；语音暂不可用，文字和频道照常。';
}

export default function App() {
  const clientDetected = useMemo(() => getHuiXiangClient() !== null, []);
  const [tokenNeeded, setTokenNeeded] = useState(false);
  // 口令要求是否已经问过网关。自动恢复登录要等它，否则会拿空口令白连一次。
  const [tokenChecked, setTokenChecked] = useState(false);
  const [token, setToken] = useState(() => store.token());
  const [state, setState] = useState<State | null>(null);
  const [chat, setChat] = useState<ChatLine[]>([]);
  // 当前频道的旧消息：进频道、重连时从本地库（必要时再问网关）取出来的一屏，往上翻继续加。
  // 实时消息仍在 chat 里，两者渲染前合并去重。
  const [historyLines, setHistoryLines] = useState<ChatLine[]>([]);
  const [historyMore, setHistoryMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  // 更早的消息本地库一份、网关一份，任一方还有就先允许继续往上翻
  const moreRef = useRef({ local: false, gateway: false });
  // 文件区最近一次的目录列表。只留一份：面板关着的时候没人看，多留是浪费
  const [files, setFiles] = useState<FilesMessage | null>(null);
  // 账号独立于语音连接：离开服务器后这条 WebSocket 还留着，账号、书签和好友继续可用
  const [account, setAccount] = useState<AccountState>(() => guestAccount());
  const [bookmarks, setBookmarks] = useState<BookmarksMessage>(() => emptyBookmarks());
  const [friends, setFriends] = useState<ContactsMessage>(() => emptyContacts());
  // 好友云聊天：登录后才连得上；连上后和好友一对一聊
  const [cloud, setCloud] = useState<CloudState>(() => emptyCloud());
  const [cloudChat, setCloudChat] = useState<CloudChat | null>(null);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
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
  const [micOn, setMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [audioReady, setAudioReady] = useState(false);

  // 音量都是本地增益：上行改编码前的 PCM，下行改每个人的播放节点，服务器不参与
  const [micGain, setMicGain] = useState(() => store.micGain());
  const [outputGain, setOutputGain] = useState(() => store.outputGain());
  const outputGainRef = useRef(outputGain);
  outputGainRef.current = outputGain;
  // 音频设备选择只对桌面客户端生效；浏览器端一律按系统默认，不读写设备偏好。
  const [micDeviceId, setMicDeviceId] = useState(() => (clientDetected ? store.micDeviceId() : ''));
  const [outputDeviceId, setOutputDeviceId] = useState(() =>
    clientDetected ? store.outputDeviceId() : '',
  );
  const micDeviceIdRef = useRef(micDeviceId);
  const outputDeviceIdRef = useRef(outputDeviceId);
  const outputDeviceSupported = useMemo(
    () => clientDetected && audioOutputSelectionSupported(),
    [clientDetected],
  );
  micDeviceIdRef.current = micDeviceId;
  outputDeviceIdRef.current = outputDeviceId;
  // 记住最近一次非零音量：拖到 0 后也可以通过扬声器按钮恢复。
  const lastAudibleOutputGain = useRef(outputGain || 1);
  const [volumes, setVolumes] = useState<Record<string, number>>(() => store.volumes());

  // 说话方式：自动（检测到人声才发）/ 常开 / 按住说话，默认自动，存本地
  const [micMode, setMicModeState] = useState<MicMode>(() => store.micMode());
  const [pttHeld, setPttHeld] = useState(false);
  const pttMode = micMode === 'ptt';
  const setMicMode = useCallback((m: MicMode) => {
    setMicModeState(m);
    store.setMicMode(m);
  }, []);
  // 输入处理开关（回声消除 / 噪声抑制 / 自动增益）：默认全开，存本地。
  const [micProcessing, setMicProcessingState] = useState<MicProcessingOptions>(() =>
    store.micProcessing(),
  );
  const micProcessingRef = useRef(micProcessing);
  micProcessingRef.current = micProcessing;
  const setMicProcessing = useCallback((next: MicProcessingOptions) => {
    micProcessingRef.current = next;
    setMicProcessingState(next);
    store.setMicProcessing(next);
  }, []);
  // 进服/重连开麦行为：两个开关都默认开启（保持原有自动恢复行为）。
  const [autoMicEnabled, setAutoMicEnabledState] = useState(() => store.autoMicEnabled());
  const autoMicEnabledRef = useRef(autoMicEnabled);
  autoMicEnabledRef.current = autoMicEnabled;
  const setAutoMicEnabled = useCallback((enabled: boolean) => {
    autoMicEnabledRef.current = enabled;
    setAutoMicEnabledState(enabled);
    store.setAutoMicEnabled(enabled);
  }, []);
  const [restoreMicState, setRestoreMicStateState] = useState(() => store.restoreMicState());
  const restoreMicStateRef = useRef(restoreMicState);
  restoreMicStateRef.current = restoreMicState;
  const setRestoreMicState = useCallback((enabled: boolean) => {
    restoreMicStateRef.current = enabled;
    setRestoreMicStateState(enabled);
    store.setRestoreMicState(enabled);
  }, []);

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

  // 开播时是否自动在频道发一条直播提示（默认开）。同样用 ref 供长生命周期回调读取。
  const [liveNotifyOn, setLiveNotifyOn] = useState(() => store.liveNotify());
  const liveNotifyOnRef = useRef(liveNotifyOn);
  liveNotifyOnRef.current = liveNotifyOn;
  // 最近一次发过开播提示的频道与时间，用于防刷屏、以及停播时判断要不要补一条「已结束」。
  const liveNoticeRef = useRef<{ channel: number; at: number } | null>(null);
  // 从 #live= 深链进来时，待自动加入并观看的目标（频道 + 主播 clientId）。
  const pendingLiveRef = useRef<{ ch: number; from: number } | null>(null);
  const liveJoinTried = useRef(false);

  // 谁在说话：从下行语音帧判出来（服务器那套 talk status 不是每个服务器都发）
  const [voiceTalking, setVoiceTalking] = useState<ReadonlySet<number>>(() => new Set<number>());
  const talkingRef = useRef<TalkingTracker | null>(null);
  if (!talkingRef.current) talkingRef.current = new TalkingTracker(setVoiceTalking);
  const talking = talkingRef.current;

  // 频道成员进出提示：上一次的成员基线 + 右下角提示队列。功能始终开启，不提供开关。
  // 网关推的是全量快照，前端 diff 出「我所在频道」的进出，不用改后端。
  const presenceBaseline = useRef<PresenceBaseline | null>(null);
  const [presenceNotices, setPresenceNotices] = useState<PresenceNotice[]>([]);
  const presenceSeq = useRef(0);

  // 串流：画面是浏览器和对方直连的 WebRTC，网关只管信令
  const [streamState, setStreamState] = useState<StreamState>(initialStreamState);

  // 网页直播（LiveKit）：谁在播由网关广播，随快照带全量列表兜底
  const [webLive, setWebLive] = useState<WebLivePublisher[]>([]);

  const gatewayRef = useRef<Gateway | null>(null);
  // 网关冷启动等待重试：gatewayWakeAttempt 显示「第 n 次」，0 表示没在重试。
  const [gatewayWakeAttempt, setGatewayWakeAttempt] = useState(0);
  const gatewayWakingRef = useRef(false);
  const gatewayWakeSeq = useRef(0);
  // 重试时被主动关掉的失败连接：它触发的 onClose 不算断线，不要清账号/报错。
  const gatewayQuietCloseRef = useRef<Gateway | null>(null);
  const playerRef = useRef<VoicePlayer | null>(null);
  const micRef = useRef<MicSender | null>(null);
  const streamRef = useRef<StreamClient | null>(null);
  const lastAddress = useRef<{ address: string; nickname: string; guest?: boolean; cloudIdentityId?: string; identityOwner: string } | null>(null);
  // 当前这条网关连接是不是游客连接：网关回推 identity 时要存到游客键，别覆盖账号身份。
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
  }, []);

  useEffect(() => {
    void tokenRequired()
      .then(setTokenNeeded)
      .finally(() => setTokenChecked(true));
  }, []);

  // 离开页面时把连接和麦克风都收掉，别让服务端留着一条僵尸会话
  useEffect(() => {
    return () => {
      streamRef.current?.reset();
      micRef.current?.stop();
      playerRef.current?.close();
      gatewayRef.current?.close();
    };
  }, []);

  // 麦克风开关、说话方式、按住说话共同决定「这一刻到底发不发」
  useEffect(() => {
    if (!micOn) return;
    micRef.current?.setMode(micMode);
    micRef.current?.setSending(pttMode ? pttHeld : true);
  }, [micMode, pttMode, pttHeld, micOn]);

  // 名单一变就把每个人的音量对齐：新来的按记下的值起步，走掉的顺手收掉
  useEffect(() => {
    const p = playerRef.current;
    if (!state || !p) return;
    const entries: Array<{ id: number; volume: number }> = [];
    eachMember(state.tree, (m) => {
      // 自己说的话不会从网关回来，不用给自己留节点
      if (m.id === state.ownId) return;
      entries.push({ id: m.id, volume: volumes[memberKey(m)] ?? DEFAULT_GAIN });
    });
    p.syncVolumes(entries);
  }, [state, volumes]);

  // 串流出错用一条 toast 报掉，不占画面位置；同一条错误只弹一次
  const lastStreamError = useRef<string | null>(null);
  useEffect(() => {
    const e = streamState.error;
    if (e && e !== lastStreamError.current) showError(e);
    lastStreamError.current = e;
  }, [streamState.error]);

  const ensurePlayer = useCallback(() => {
    if (!playerRef.current) {
      // 亮不亮看解码后的实际音量：开着麦一直发静音帧的人不算在说话
      const player = new VoicePlayer((clientId, level) => {
        if (level > TALK_LEVEL) talking.heard(clientId);
      });
      playerRef.current = player;
      // 建好播放器就按当前扬声器音量与静音态落地：音量为 0 视为静音，否则保持出声。
      player.setOutputVolume(outputGainRef.current);
      player.setMuted(outputGainRef.current === 0);
      // 创建播放器时应用已保存的输出设备；失效时回退系统默认并提示。
      const preferredOutput = outputDeviceIdRef.current;
      if (outputDeviceSupported && preferredOutput) {
        void player.setOutputDevice(preferredOutput).catch(() => {
          outputDeviceIdRef.current = '';
          setOutputDeviceId('');
          store.setOutputDeviceId('');
          Toast.warning('已保存的扬声器不可用，已恢复系统默认');
        });
      }
      setAudioReady(webCodecsAvailable());
    }
    playerRef.current.resume();
    return playerRef.current;
  }, [talking, outputDeviceSupported]);

  // 浏览器的自动播放策略会把手势之前创建的 AudioContext 挂起。用户在页面上的第一次
  // 点击/按键都算手势，统一拿它把播放器唤醒一次，避免「进服后听不到、要先动音量」。
  useEffect(() => {
    const unlock = () => playerRef.current?.resume();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, []);

  /**
   * 打开麦克风并开始发送。silent=true 用于「进服时自动恢复上次开麦状态」：
   * 没有权限或浏览器不支持时静默失败、保持闭麦，不弹 Toast 打扰。
   */
  const startMic = useCallback(
    async (
      silent = false,
      deviceIdOverride?: string,
      processingOverride?: MicProcessingOptions,
    ): Promise<boolean> => {
      if (micRef.current) return true;
      // 自动恢复开麦时，只有麦克风权限已经授权才真正去开，避免页面一加载就弹权限框
      if (silent && deviceIdOverride === undefined) {
        try {
          const status = await navigator.permissions.query({ name: 'microphone' as unknown as PermissionName });
          if (status.state !== 'granted') return false;
        } catch {
          return false;
        }
      }
      if (!micCodecAvailable()) {
        if (!silent) showError(webCodecsUnsupportedTip());
        return false;
      }
      const s = stateRef.current;
      const codec = s ? (findChannel(s.tree, s.ownChannel)?.codec ?? 4) : 4;
      const deviceId = deviceIdOverride ?? (clientDetected ? micDeviceIdRef.current : '');
      const processing = processingOverride ?? micProcessingRef.current;
      let mic = new MicSender();
      try {
        const g = gatewayRef.current;
        const onFrame = (opus: Uint8Array) => g?.voice(codec, opus);
        const onLevel = (level: number) => setMicLevel(level);
        try {
          await mic.start(onFrame, onLevel, deviceId, processing);
        } catch (startError) {
          // 只有「使用已保存设备」时失败才回退系统默认；显式切设备由调用方决定是否恢复旧设备。
          if (!deviceId || deviceIdOverride !== undefined) throw startError;
          mic.stop();
          mic = new MicSender();
          await mic.start(onFrame, onLevel, '', processing);
          micDeviceIdRef.current = '';
          setMicDeviceId('');
          store.setMicDeviceId('');
          Toast.warning('已保存的麦克风不可用，已恢复系统默认');
        }
        micRef.current = mic;
        setMicOn(true);
        // 开麦时解除服务器端输入静音；仅切换设备（deviceIdOverride 传入）只换采集，不改 mute 状态。
        if (deviceIdOverride === undefined) {
          const s0 = stateRef.current;
          gatewayRef.current?.setMuted(false, s0?.outputMuted ?? false);
          if (s0) {
            const st = { ...s0, inputMuted: false };
            stateRef.current = st;
            setState(st);
            // 记下「现在是开麦」，下次短暂退出再进来照此恢复
            store.setMutePref(false, st.outputMuted);
          }
        }
        // 记住的音量在开麦时补上，不然要再拖一次滑块才生效
        mic.setVolume(micGain);
        mic.setMode(micMode);
        mic.setSending(!pttMode);
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!silent) showError(msg.includes('Permission') ? '没有麦克风权限' : `麦克风打不开：${msg}`);
        mic.stop();
        return false;
      }
    },
    [micGain, micMode, pttMode, clientDetected],
  );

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
  }, []);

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
          gatewayQuietCloseRef.current = existing;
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
          if (guestConnectRef.current) store.setGuestIdentity(v);
          else store.setIdentity(v);
        },
        onState: (s) => {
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
                autoMicEnabledRef.current &&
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
          // 重试期间被我们主动关掉的失败连接：onClose 是清理副作用，不是断线，别清账号/报错。
          if (self !== null && gatewayQuietCloseRef.current === self) {
            gatewayQuietCloseRef.current = null;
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
      gatewayRef.current = g;
      try {
        await waitOpen(g);
        return g;
      } catch (e) {
        if (gatewayRef.current === g) gatewayRef.current = null;
        gatewayQuietCloseRef.current = g;
        try {
          g.close();
        } catch {
          /* 已经关掉了 */
        }
        throw e;
      }
    },
    [talking, notifyMessage, startMic],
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
    [openGateway],
  );

  // 页面一打开就把网关连上：浏览器若还带着「记住我」cookie，网关会在这条连接上恢复账号登录，
  // 不用等用户点连接。口令必需的部署里，没填口令就不试，免得白挨一次 1008 拒绝。
  const booted = useRef(false);
  useEffect(() => {
    if (!tokenChecked || booted.current) return;
    if (tokenNeeded && !store.token().trim()) return;
    booted.current = true;
    void openGateway(tokenNeeded ? store.token() : '').catch(() => {
      /* 自动恢复失败不该打扰用户：手动点连接时还会再试一次 */
    });
  }, [tokenChecked, tokenNeeded, openGateway]);

  const disconnect = useCallback(() => {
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
  }, [talking]);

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
  }, []);

  // 开播/下播时在当前频道发一条聊天提示（仅在已连接、开了开关、且同频道 30s 内不重复时发）。
  const announceLive = useCallback(async (active: boolean) => {
    const st = stateRef.current;
    if (!st || st.phase !== 'connected') return;
    const now = Date.now();
    if (active) {
      const channel = st.ownChannel;
      if (!channel || !liveNotifyOnRef.current) return;
      const prev = liveNoticeRef.current;
      if (prev && prev.channel === channel && now - prev.at < 30_000) return;
      const url = await makeLiveLink(channel, st.ownId);
      if (!url) return;
      liveNoticeRef.current = { channel, at: now };
      gatewayRef.current?.say(`📺 我正在网页直播，点此观看：${url}`, channel);
    } else {
      // 停播：只有刚在这个频道发过开播提示（12 小时内）才补一条结束，避免乱发。
      const prev = liveNoticeRef.current;
      if (!prev || !prev.at || now - prev.at > 12 * 60 * 60 * 1000) return;
      gatewayRef.current?.say('📴 网页直播已结束', prev.channel);
      liveNoticeRef.current = null;
    }
  }, [makeLiveLink]);

  const doConnect = useCallback(
    async (opts: ConnectOptions, useToken: string) => {
      lastCreds.current = { host: opts.host, port: opts.port, password: opts.password ?? '', token: useToken };
      guestConnectRef.current = !!opts.guest;
      setError(null);
      setConnecting(true);
      talking.reset();
      gwPingWindow.current.reset();
      srvPingWindow.current.reset();
      setPing({ gateway: null, server: null });
      setPingHistory([]);
      // 记住的是「用户自己的昵称」：登录时连进来用的是账号名，退出登录后重连还要回到自定义昵称
      const remembered = opts.nickname === store.nickname() ? opts.nickname : store.nickname() || opts.nickname;
      lastAddress.current = { address: opts.host, nickname: remembered, guest: opts.guest,
        cloudIdentityId: opts.cloudIdentityId, identityOwner: (account.email || account.username).trim().toLowerCase() };
      setChat([]);
      try {
        ensurePlayer();
        const g = await openGatewayWithWake(useToken);
        streamRef.current?.reset();
        streamRef.current = new StreamClient({
          send: (m) => g.stream(m),
          onChange: setStreamState,
          log: (m) => console.info('[stream]', m),
          liveKitToken: (publish) => fetchLiveKitToken(stateRef.current?.fileToken ?? '', publish),
          liveKitPublishState: (active) => {
            void reportLivePublishing(stateRef.current?.fileToken ?? '', active);
            void announceLive(active);
          },
        });
        g.connect(opts);
      } catch (e) {
        setConnecting(false);
        // 1008（网关口令不对）已由 onClose 统一报错，这里不再重复；其余（如连不上网关）补一条
        if ((e as { code?: number })?.code !== 1008) {
          setError((prev) => prev ?? (e instanceof Error ? e.message : String(e)));
        }
      }
    },
    [ensurePlayer, talking, openGatewayWithWake, account.email, account.username, announceLive],
  );

  const connect = useCallback(
    async (opts: ConnectOptions) => {
      if (tokenNeeded) store.setToken(token);
      // 游客登录始终用用户自己填的昵称，哪怕已登录 myTeamSpeak；账号登录在已登录时强制用账号名。
      // 只有真正用的是用户自己的昵称才写回本地，免得账号名覆盖掉 huixiang.nickname
      const nickname = opts.guest ? opts.nickname : effectiveNickname(account, opts.nickname);
      if (opts.guest || !accountNickname(account)) store.setNickname(opts.nickname);
      // 游客就是游客：进服前彻底退出账号（删掉记住登录的 cookie、让网关丢弃账号会话），
      // 并使用与账号分开的游客身份，避免服务器把游客认成已登录账号。
      if (opts.guest) {
        await forgetAccount();
        gatewayRef.current?.accountLogout();
      }
      const identity = opts.guest ? store.guestIdentity() : store.identity();
      void doConnect({ ...opts, nickname, identity }, tokenNeeded ? token : '');
    },
    [account, doConnect, token, tokenNeeded],
  );

  const reconnectSame = useCallback(() => {
    const last = lastAddress.current;
    if (!last) return;
    void doConnect(
      {
        host: last.address,
        port: 9987,
        nickname: last.guest ? last.nickname : effectiveNickname(account, last.nickname),
        password: '',
        identity: last.guest ? store.guestIdentity() : store.identity(),
        guest: last.guest,
        cloudIdentityId: last.identityOwner && last.identityOwner === (account.email || account.username).trim().toLowerCase() ? last.cloudIdentityId : undefined,
      },
      tokenNeeded ? token : '',
    );
  }, [account, doConnect, token, tokenNeeded]);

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
  }, []);

  // 打开分享连接时（URL 带 #join=）自动以「匿名用户」身份进服，无需手动填地址/口令；
  // 带 #live= 时是直播深链，进服后还会自动进目标频道并订阅该主播。
  // 关键：不仅首次加载要处理，页内点击聊天里的链接（只改 hash、不刷新）也要能生效，
  // 否则用户点聊天里的直播链接会「没反应」打不开。
  const handleShareLink = useCallback(async (rawHash: string) => {
    const m = rawHash.match(/^#(join|live)=(.+)$/);
    if (!m) return;
    const clearHash = () => window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const payload = await decodeShare(m[2]);
    if (!payload) {
      setError('分享连接无效或已损坏');
      clearHash();
      return;
    }
    // 已经在同一服务器里：不要重连、也不要把已登录账号踢成游客，直接切到目标频道/直播。
    const st = stateRef.current;
    const currentHost = (lastCreds.current.host || '').toLowerCase();
    if (payload.live && st && st.phase === 'connected' && currentHost && currentHost === payload.h.toLowerCase()) {
      liveJoinTried.current = false;
      if (st.ownChannel === payload.live.ch) {
        void streamRef.current?.watchLiveKit(payload.live.from);
      } else {
        pendingLiveRef.current = { ch: payload.live.ch, from: payload.live.from };
        gatewayRef.current?.join(payload.live.ch);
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
    await forgetAccount();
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
  }, [tokenNeeded, doConnect]);

  useEffect(() => {
    if (!tokenChecked) return;
    void handleShareLink(window.location.hash);
    const onHash = () => { void handleShareLink(window.location.hash); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [tokenChecked, handleShareLink]);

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
  }, [state?.ownChannel, state?.phase]);

  const accountLogin = useCallback(
    async (email: string, password: string, otp: string) => {
      if (tokenNeeded && !token.trim()) {
        showError('先填网关访问口令');
        return;
      }
      setAccount({ ...guestAccount(), phase: 'busy' });
      try {
        const g = await openGatewayWithWake(tokenNeeded ? token : '');
        g.accountLogin(email, password, otp);
      } catch (e) {
        setAccount(guestAccount());
        // 1008（网关口令不对）已由 onClose 统一报错，这里不再重复弹提示；其余（如连不上网关）补一条
        if ((e as { code?: number })?.code !== 1008) {
          setError((prev) => prev ?? (e instanceof Error ? e.message : String(e)));
        }
      }
    },
    [openGatewayWithWake, token, tokenNeeded],
  );

  const accountLogout = useCallback(() => {
    // 显式退出：网关丢掉会话，浏览器删掉 cookie，下次打开就要重新输密码。
    void forgetAccount();
    const g = gatewayRef.current;
    if (g?.isOpen) g.accountLogout();
    else setAccount(guestAccount());
  }, []);

  const accountRefresh = useCallback(() => {
    gatewayRef.current?.accountRefresh();
  }, []);

  const changeAccountAvatar = useCallback(
    async (file: File) => {
      const token = account.fileToken;
      if (!token) {
        showError('账号还没准备好，稍后再试');
        return;
      }
      const error = await uploadAccountAvatar(file, token);
      if (error) showError(error);
      else Toast.success('头像已更新');
    },
    [account.fileToken],
  );

  const removeAccountAvatarNow = useCallback(async () => {
    const token = account.fileToken;
    if (!token) {
      showError('账号还没准备好，稍后再试');
      return;
    }
    const error = await removeAccountAvatar(token);
    if (error) showError(error);
    else Toast.success('账号头像已删除');
  }, [account.fileToken]);

  // 浏览器把页面放进往返缓存（bfcache，后退/前进时）会硬断开 WebSocket，
  // 控制台就是那句 Page entered Back-Forward Cache。恢复后这条连接已经是死的：
  // 界面还显示「已连接」，文字和语音却发不出去。这里在 pagehide 主动收尾，
  // 在 pageshow（persisted）恢复时自动重连一次。
  const hadSession = useRef(false);

  useEffect(() => {
    const onPageHide = () => {
      hadSession.current = !!stateRef.current;
      // 串流的 RTCPeerConnection 也要收掉，否则冻结期间还在推画面
      streamRef.current?.reset();
      micRef.current?.stop();
      micRef.current = null;
      gatewayRef.current?.close();
      gatewayRef.current = null;
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted || !hadSession.current) return;
      hadSession.current = false;
      setMicOn(false);
      setMicLevel(0);
      setPttHeld(false);
      if (lastAddress.current) {
        Toast.info('页面从缓存恢复，正在重新连接…');
        reconnectSame();
      } else {
        setState(null);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [reconnectSame]);

  const joinChannel = useCallback((cid: number, password = '') => {
    gatewayRef.current?.join(cid, password);
  }, []);

  const say = useCallback((text: string) => {
    const s = stateRef.current;
    if (!s || !text.trim()) return;
    gatewayRef.current?.say(text, s.ownChannel, 0);
  }, []);

  /** 服务器私聊：target 指定某个在线成员，官方客户端（TS5/TS6）收得到。 */
  const sayTo = useCallback((clientId: number, text: string) => {
    const s = stateRef.current;
    if (!s || !text.trim() || clientId <= 0) return;
    gatewayRef.current?.say(text, s.ownChannel, clientId);
  }, []);

  /** 修改自己的服务器昵称；本地记住新名字，服务器更新后经 state 推回。 */
  const rename = useCallback((name: string) => {
    const n = name.trim();
    if (!n) return;
    store.setNickname(n);
    gatewayRef.current?.rename(n);
  }, []);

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

  // 切换「开播时在聊天通知」。纯本地开关，无需浏览器权限。
  const toggleLiveNotify = useCallback(() => {
    setLiveNotifyOn((v) => {
      const next = !v;
      store.setLiveNotify(next);
      return next;
    });
  }, []);

  /**
   * 取一页频道历史：先本地库（快、离线也有），再让网关补一份（换设备、或者本地还没攒到的部分）。
   * before 传 0 表示最近一屏；往上翻时传当前最早一条的时间。
   */
  const loadHistory = useCallback(async (cid: number, before: number) => {
    const s = stateRef.current;
    if (!s || cid <= 0) return;
    const server = serverKey(s.address);
    if (!server) return;
    setHistoryBusy(true);
    try {
      const page = await loadPage(server, cid, before, HISTORY_PAGE);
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
  }, []);

  // 进频道、重连或换服务器：上一个频道的历史作废，带出这个频道的最近一屏
  const connectedChannel = state?.phase === 'connected' ? state.ownChannel : 0;
  const connectedAddress = state?.phase === 'connected' ? state.address : '';
  useEffect(() => {
    setHistoryLines([]);
    setHistoryMore(false);
    moreRef.current = { local: false, gateway: false };
    if (connectedChannel > 0) void loadHistory(connectedChannel, 0);
  }, [connectedChannel, connectedAddress, loadHistory]);

  /** 滚到顶时往上翻一页。 */
  const loadMoreHistory = useCallback(() => {
    if (historyBusy || !historyMore) return;
    const s = stateRef.current;
    if (!s || s.ownChannel <= 0) return;
    const oldest = historyLines[0];
    void loadHistory(s.ownChannel, oldest ? oldest.time : 0);
  }, [historyBusy, historyMore, historyLines, loadHistory]);

  /** 主聊天面板只显示「当前频道」的频道消息；私聊（mode 1）不进这里，只在好友抽屉里按人显示。 */
  const visibleChat = useMemo(() => {
    const live = chat.filter(
      (l) => l.mode === 2 && (!(l.channel > 0) || l.channel === connectedChannel),
    );
    return mergeLines(historyLines, live);
  }, [chat, historyLines, connectedChannel]);

  /** 要一层目录的文件列表；答案从 onFiles 回来。 */
  const listFiles = useCallback((cid: number, path: string) => {
    gatewayRef.current?.listFiles(cid, path);
  }, []);

  /** 麦克风音量：改采集增益，开麦后立刻生效，并记住下次。 */
  const changeMicGain = useCallback((v: number) => {
    const g = clampGain(v);
    setMicGain(g);
    store.setMicGain(g);
    micRef.current?.setVolume(g);
    // 用户第一次拖音量也是一次手势，顺手把被浏览器挂起的播放器唤醒
    playerRef.current?.resume();
    // 音量即静音：拖到 0 就告诉服务器「我静音了」，拉回来自动解除。
    const s = stateRef.current;
    const wantMuted = g === 0;
    if (s && s.inputMuted !== wantMuted) {
      const st = { ...s, inputMuted: wantMuted };
      stateRef.current = st;
      setState(st);
      gatewayRef.current?.setMuted(wantMuted, st.outputMuted);
      store.setMutePref(wantMuted, st.outputMuted);
    }
  }, []);

  /** 扬声器总音量：改下行总线增益，立刻生效，并记住下次。 */
  const changeOutputGain = useCallback((v: number) => {
    const g = clampGain(v);
    if (g > 0) lastAudibleOutputGain.current = g;
    outputGainRef.current = g;
    setOutputGain(g);
    store.setOutputGain(g);
    playerRef.current?.resume();
    playerRef.current?.setOutputVolume(g);
    // 音量即静音：拖到 0 本地静音，拉回来自动解除（以音量为准）。
    const muted = g === 0;
    playerRef.current?.setMuted(muted);
    const s = stateRef.current;
    if (s && s.outputMuted !== muted) {
      const st = { ...s, outputMuted: muted };
      stateRef.current = st;
      setState(st);
      gatewayRef.current?.setMuted(st.inputMuted, muted);
      store.setMutePref(st.inputMuted, muted);
    }
  }, []);

  /**
   * 切换麦克风设备：未开麦只保存偏好；开麦中停旧启新，保留开麦状态与语音设置。
   * 新设备打不开就恢复原设备，再失败则闭麦并提示，避免静默失声。
   */
  const changeMicDevice = useCallback(
    async (rawId: string) => {
      if (!clientDetected) return;
      const next = rawId.trim();
      const prev = micDeviceIdRef.current;
      if (next === prev) return;
      if (!micRef.current) {
        micDeviceIdRef.current = next;
        setMicDeviceId(next);
        store.setMicDeviceId(next);
        return;
      }
      micRef.current.stop();
      micRef.current = null;
      const ok = await startMic(true, next);
      if (ok) {
        micDeviceIdRef.current = next;
        setMicDeviceId(next);
        store.setMicDeviceId(next);
        return;
      }
      const restored = await startMic(true, prev);
      if (restored) {
        showError('麦克风切换失败，已恢复原设备');
      } else {
        const activeMic = micRef.current as MicSender | null;
        activeMic?.stop();
        micRef.current = null;
        setMicOn(false);
        setMicLevel(0);
        setPttHeld(false);
        const s = stateRef.current;
        gatewayRef.current?.setMuted(true, s?.outputMuted ?? false);
        if (s) {
          const st = { ...s, inputMuted: true };
          stateRef.current = st;
          setState(st);
          store.setMutePref(true, st.outputMuted);
        }
        showError('麦克风切换失败，已关闭麦克风');
      }
    },
    [clientDetected, startMic],
  );

  /**
   * 切换回声消除 / 噪声抑制 / 自动增益：立即保存；正在开麦时安全重启采集以应用新设置。
   * 新设置启动失败先回退旧设置，再失败才闭麦并提示，避免静默失声。
   */
  const changeMicProcessing = useCallback(
    (key: keyof MicProcessingOptions, enabled: boolean) => {
      const prev = micProcessingRef.current;
      if (prev[key] === enabled) return;
      const next = { ...prev, [key]: enabled };
      setMicProcessing(next);
      if (!micRef.current) return;
      const deviceId = clientDetected ? micDeviceIdRef.current : '';
      micRef.current.stop();
      micRef.current = null;
      void (async () => {
        const ok = await startMic(true, deviceId, next);
        if (ok) return;
        const restored = await startMic(true, deviceId, prev);
        if (restored) {
          setMicProcessing(prev);
          showError('切换输入处理失败，已恢复原设置');
          return;
        }
        setMicOn(false);
        setMicLevel(0);
        setPttHeld(false);
        const s = stateRef.current;
        gatewayRef.current?.setMuted(true, s?.outputMuted ?? false);
        if (s) {
          const st = { ...s, inputMuted: true };
          stateRef.current = st;
          setState(st);
          store.setMutePref(true, st.outputMuted);
        }
        showError('切换输入处理失败，已关闭麦克风');
      })();
    },
    [clientDetected, setMicProcessing, startMic],
  );

  /** 切换扬声器设备：保存偏好并立即应用到播放器；失败保持原设备并提示。 */
  const changeOutputDevice = useCallback(
    async (rawId: string) => {
      if (!clientDetected) return;
      const next = rawId.trim();
      if (next === outputDeviceIdRef.current) return;
      if (!outputDeviceSupported) {
        // 环境不支持切换时仍允许把失效的旧设备记录清回系统默认。
        if (next === '') {
          outputDeviceIdRef.current = '';
          setOutputDeviceId('');
          store.setOutputDeviceId('');
          return;
        }
        Toast.warning('当前环境不支持切换扬声器设备');
        return;
      }
      const player = playerRef.current;
      if (player) {
        try {
          await player.setOutputDevice(next);
        } catch (e) {
          showError(`切换扬声器失败：${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
      outputDeviceIdRef.current = next;
      setOutputDeviceId(next);
      store.setOutputDeviceId(next);
    },
    [clientDetected, outputDeviceSupported],
  );

  /** 个人音量：按 uid 记住，他换频道、重连回来还是这个音量。 */
  const changeMemberVolume = useCallback((member: Member, v: number) => {
    const g = clampGain(v);
    const key = memberKey(member);
    playerRef.current?.setVolume(member.id, g);
    setVolumes((prev) => {
      const next = { ...prev, [key]: g };
      store.setVolumes(next);
      return next;
    });
  }, []);

  const toggleOutput = useCallback(() => {
    const s = stateRef.current;
    if (!s) return;
    if (s.outputMuted || outputGainRef.current === 0) {
      // 按钮静音不覆盖保存的音量；如果滑块本身已归零，则恢复最近的非零值。
      changeOutputGain(outputGainRef.current || lastAudibleOutputGain.current);
      return;
    }
    lastAudibleOutputGain.current = outputGainRef.current;
    gatewayRef.current?.setMuted(s.inputMuted, true);
    playerRef.current?.setMuted(true);
    const st = { ...s, outputMuted: true };
    stateRef.current = st;
    setState(st);
    store.setMutePref(st.inputMuted, true);
  }, [changeOutputGain]);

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
  }, []);

  const setAwayMessage = useCallback((message: string) => {
    const s = stateRef.current;
    // 未暂离时也可先保存离开消息：服务器会存下 client_away_message，之后暂离生效。
    gatewayRef.current?.setAway(s?.away ?? false, message);
  }, []);

  const toggleInput = useCallback(async () => {
    if (micOn) {
      micRef.current?.stop();
      micRef.current = null;
      setMicOn(false);
      setMicLevel(0);
      setPttHeld(false);
      // 告诉服务器「我静音了」，这样官方客户端（TS5/TS6）里也会显示麦克风静音图标
      const s = stateRef.current;
      gatewayRef.current?.setMuted(true, s?.outputMuted ?? false);
      if (s) {
        const st = { ...s, inputMuted: true };
        stateRef.current = st;
        setState(st);
        // 记住「现在是闭麦」，下次短暂退出再进来照此恢复
        store.setMutePref(true, st.outputMuted);
      }
      return;
    }
    await startMic(false);
  }, [micOn, startMic]);

  // 桌面客户端托盘/全局快捷键发来的命令，复用页面内同一套麦克风与按住说话逻辑。
  useEffect(() => {
    if (!clientDetected) return;
    const onClientCommand = (event: Event) => {
      const detail = (event as CustomEvent<ClientCommandDetail>).detail;
      if (!detail || typeof detail !== 'object') return;
      if (detail.action === 'toggle-mute') {
        void toggleInput();
        return;
      }
      if (detail.action === 'push-to-talk') {
        if (detail.pressed === true) {
          if (pttMode && micOn) {
            setPttHeld(true);
          } else if (!micOn) {
            Toast.info({ content: '按住说话需要先开启麦克风', duration: 3 });
          } else {
            Toast.info({ content: '请先在设置 → 语音中切换到「按住说话」', duration: 3 });
          }
        } else {
          setPttHeld(false);
        }
      }
    };
    window.addEventListener(CLIENT_COMMAND_EVENT, onClientCommand);
    return () => window.removeEventListener(CLIENT_COMMAND_EVENT, onClientCommand);
  }, [clientDetected, toggleInput, pttMode, micOn]);

  const connected = state?.phase === 'connected';

  // 自己这一侧：麦克风开着、这一刻真的在发（按住说话得按着）、电平够响。
  // 下行收不到自己的帧（服务器不回传），所以自己只能靠采集电平来亮。
  const ownTalking = micOn && (!pttMode || pttHeld) && micLevel > TALK_LEVEL;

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

  // 好友云聊天的动作都通过网关连接发出去，用 ref 拿最新那条
  const cloudConnect = useCallback(() => gatewayRef.current?.cloudConnect(), []);
  const cloudDisconnect = useCallback(() => gatewayRef.current?.cloudDisconnect(), []);
  const cloudOpen = useCallback((friend: Friend) => gatewayRef.current?.cloudOpen(friend.id), []);
  const cloudSendTo = useCallback(
    (roomId: string, text: string) => gatewayRef.current?.cloudSend(roomId, text),
    [],
  );
  const cloudLoadHistory = useCallback((roomId: string) => gatewayRef.current?.cloudHistory(roomId), []);

  // 频道管理：动作都通过网关连接发出去；结果从 onChanOp 以 Toast 提示
  const createChannel = useCallback((patch: ChannelCreate) => gatewayRef.current?.createChannel(patch), []);
  const editChannel = useCallback((cid: number, patch: ChannelPatch) => gatewayRef.current?.editChannel(cid, patch), []);
  const deleteChannel = useCallback((cid: number) => gatewayRef.current?.deleteChannel(cid), []);
  const kickMember = useCallback(
    (member: Member, reason: string) => gatewayRef.current?.kickClient(member.id, false, reason),
    [],
  );
  const kickFromChannel = useCallback(
    (member: Member, reason: string) => gatewayRef.current?.kickClient(member.id, true, reason),
    [],
  );
  const banMember = useCallback(
    (member: Member, seconds: number, reason: string) => gatewayRef.current?.banClient(member.id, seconds, reason),
    [],
  );
  // 资料卡：向服务器补问某人的公开字段（答案从 onPerson 回来并缓存）
  const requestPerson = useCallback((clientId: number) => gatewayRef.current?.requestPerson(clientId), []);
  // 服务器事件面板：打开时向网关要一份本会话的历史事件
  const requestServerEvents = useCallback(() => gatewayRef.current?.requestServerEvents(), []);
  /** 戳一戳某个成员；成功/失败由网关的 onChanOp 回执弹提示。 */
  const poke = useCallback(
    (clientId: number) => gatewayRef.current?.poke(clientId, pokeText.trim()),
    [pokeText],
  );

  const content = useMemo(() => {
    if (!state) {
      return (
        <ConnectPage
          tokenNeeded={tokenNeeded}
          token={token}
          onTokenChange={setToken}
          connecting={connecting}
          error={error}
          account={account}
          bookmarks={bookmarks}
          onConnect={connect}
          onDismissError={() => setError(null)}
          onAccountLogin={accountLogin}
          onAccountLogout={accountLogout}
          onAccountRefresh={accountRefresh}
          gatewayWakeAttempt={gatewayWakeAttempt}
        />
      );
    }
    return (
      <ServerHome
        state={state}
        chat={visibleChat}
        allChat={chat}
        chatMore={historyMore}
        chatBusy={historyBusy}
        onLoadMoreChat={loadMoreHistory}
        files={files}
        fileToken={state.fileToken ?? ''}
        avatarToken={state.avatarToken ?? ''}
        account={account}
        friends={friends}
        cloud={cloud}
        cloudChat={cloudChat}
        cloudNotice={cloudNotice}
        onCloudConnect={cloudConnect}
        onCloudDisconnect={cloudDisconnect}
        onCloudOpen={cloudOpen}
        onCloudSend={cloudSendTo}
        onCloudHistory={cloudLoadHistory}
        onDismissCloudNotice={() => setCloudNotice(null)}
        onAccountLogout={accountLogout}
        onAccountRefresh={accountRefresh}
        onAvatarChange={changeAccountAvatar}
        onAvatarRemove={removeAccountAvatarNow}
        pingTotal={pingTotal}
        pingHistory={pingHistory}
        micOn={micOn}
        micLevel={micLevel}
        micGain={micGain}
        outputGain={outputGain}
        micDeviceId={micDeviceId}
        outputDeviceId={outputDeviceId}
        outputDeviceSupported={outputDeviceSupported}
        volumes={volumes}
        talkingIds={voiceTalking}
        ownTalking={ownTalking}
        micMode={micMode}
        micProcessing={micProcessing}
        autoMicEnabled={autoMicEnabled}
        restoreMicState={restoreMicState}
        onAutoMicEnabledChange={setAutoMicEnabled}
        onRestoreMicStateChange={setRestoreMicState}
        pttHeld={pttHeld}
        audioReady={audioReady}
        stream={streamState}
        webLive={webLive}
        notifyOn={notifyOn}
        notifySupported={notifySupported()}
        notifyPermissionState={notifyPermissionState}
        onToggleNotify={toggleNotify}
        liveNotifyOn={liveNotifyOn}
        onToggleLiveNotify={toggleLiveNotify}
        away={state.away}
        awayMessage={state.awayMessage}
        onToggleAway={toggleAway}
        onSetAwayMessage={setAwayMessage}
        onMicMode={setMicMode}
        onMicProcessingChange={changeMicProcessing}
        onPttHold={setPttHeld}
        onJoinChannel={joinChannel}
        onSay={say}
        onRename={rename}
        onPrivately={sayTo}
        onListFiles={listFiles}
        onMicGain={changeMicGain}
        onOutputGain={changeOutputGain}
        onMicDeviceChange={changeMicDevice}
        onOutputDeviceChange={changeOutputDevice}
        onMemberVolume={changeMemberVolume}
        onToggleInput={toggleInput}
        onToggleOutput={toggleOutput}
        onDisconnect={disconnect}
        onShareLink={makeShareLink}
        onReconnect={reconnectSame}
        onShareScreen={shareScreen}
        onShareLive={shareLive}
        onStopShare={stopShare}
        onVolcMount={mountVolc}
        onWatch={watchStream}
        onStopWatch={stopWatch}
        onCreateChannel={createChannel}
        onEditChannel={editChannel}
        onDeleteChannel={deleteChannel}
        onKickMember={kickMember}
        onKickFromChannel={kickFromChannel}
        onBanMember={banMember}
        personDetails={personDetails}
        onPerson={requestPerson}
        serverEvents={serverEvents}
        onRequestEvents={requestServerEvents}
        onPoke={poke}
        pokeText={pokeText}
        onPokeText={setPokeText}
      />
    );
  }, [
    state,
    visibleChat,
    // memo 里除了 visibleChat 还直接用了原始 chat（allChat={chat}），漏写会拿到过期列表
    chat,
    historyMore,
    historyBusy,
    files,
    account,
    bookmarks,
    friends,
    cloud,
    cloudChat,
    cloudNotice,
    pingTotal,
    pingHistory,
    tokenNeeded,
    token,
    connecting,
    gatewayWakeAttempt,
    error,
    micOn,
    micLevel,
    micGain,
    outputGain,
    micDeviceId,
    outputDeviceId,
    outputDeviceSupported,
    changeMicDevice,
    changeOutputDevice,
    volumes,
    voiceTalking,
    ownTalking,
    micMode,
    micProcessing,
    setMicMode,
    changeMicProcessing,
    autoMicEnabled,
    restoreMicState,
    setAutoMicEnabled,
    setRestoreMicState,
    pttHeld,
    audioReady,
    streamState,
    webLive,
    notifyOn,
    notifyPermissionState,
    toggleNotify,
    liveNotifyOn,
    toggleLiveNotify,
    toggleAway,
    setAwayMessage,
    connect,
    joinChannel,
    loadMoreHistory,
    say,
    sayTo,
    rename,
    listFiles,
    changeMicGain,
    changeOutputGain,
    changeMemberVolume,
    toggleInput,
    toggleOutput,
    disconnect,
    makeShareLink,
    reconnectSame,
    shareScreen,
    shareLive,
    mountVolc,
    stopShare,
    watchStream,
    stopWatch,
    cloudConnect,
    cloudDisconnect,
    cloudOpen,
    cloudSendTo,
    cloudLoadHistory,
    accountLogin,
    accountLogout,
    accountRefresh,
    changeAccountAvatar,
    removeAccountAvatarNow,
    createChannel,
    editChannel,
    deleteChannel,
    kickMember,
    kickFromChannel,
    banMember,
    personDetails,
    requestPerson,
    serverEvents,
    requestServerEvents,
    poke,
    pokeText,
    setPokeText,
  ]);

  return (
    <div className={connected ? 'app app-connected' : 'app'}>
      {content}
      <PresenceToasts items={presenceNotices} />
    </div>
  );
}
