import { type LiveClarity, type StreamState } from "../stream";
import type { PingPoint, PingSample } from "../pingStats";
import { type AccountState, type ChannelCreate, type ChannelPatch, type ChatLine, type CloudChat, type CloudState, type ContactsMessage, type FilesMessage, type Friend, type Member, type MicMode, type MicProcessingOptions, type MicRuntimeStatus, type PersonDetails, type ServerEvent, type State, type WebLivePublisher } from "../protocol";

export interface ServerViewProps {
  avatarToken: string;
  /** 两段延迟串联后的总延迟：过去 5 秒的均值 ± 标准差（ms），未知为 null。 */
  pingTotal: PingSample | null;
  /** 最近 60 秒、约每秒一个的总延迟采样点，供悬停面板曲线图使用。 */
  pingHistory: PingPoint[];
  /** 修改自己的服务器昵称（clientupdate client_nickname）。 */
  onRename?: (name: string) => void;
  onDisconnect: () => void;
  /** 生成服务器分享连接（加密后的 URL）；返回空串表示当前没有可分享的信息。 */
  onShareLink?: () => Promise<string>;
  /** 本会话的服务器事件（进/出/切换频道）。 */
  serverEvents?: ServerEvent[];
  /** 打开「服务器事件」面板时向网关补一份历史。 */
  onRequestEvents?: () => void;
  /** 自己是否暂离。 */
  away?: boolean;
  awayMessage?: string;
  onToggleAway?: (away: boolean) => void;
  onSetAwayMessage?: (message: string) => void;
}

export interface ChannelViewProps {
  onJoinChannel: (cid: number, password?: string) => void;
  /** 成员资料卡：服务器补问回来的公开字段（按 clientId 缓存）。 */
  personDetails?: Record<number, PersonDetails>;
  onPerson?: (clientId: number) => void;
  /** 戳一戳某个成员（资料卡右上角按钮）。 */
  onPoke?: (clientId: number) => void;
  /** 新建频道（网关 tsproto.ChannelEdits 已实现，权限由服务器判定）。 */
  onCreateChannel?: (patch: ChannelCreate) => void;
  /** 修改频道：只提交要改的字段。 */
  onEditChannel?: (cid: number, patch: ChannelPatch) => void;
  /** 删除频道（连同子频道，成员移到默认频道）。 */
  onDeleteChannel?: (cid: number) => void;
  /** 把成员踢出当前频道（回到默认频道）。 */
  onKickMember?: (member: Member, reason: string) => void;
  /** 把成员从服务器上踢出。 */
  onKickFromChannel?: (member: Member, reason: string) => void;
  /** 封禁成员；seconds 为 0 表示永久。 */
  onBanMember?: (member: Member, seconds: number, reason: string) => void;
}

export interface VoiceViewProps {
  micOn: boolean;
  micLevel: number;
  ownTalking: boolean;
  talkingIds: ReadonlySet<number>;
  onToggleInput: () => void;
  onToggleOutput: () => void;
  /** 说话方式：自动（检测到人声才发）/ 常开 / 按住说话，默认自动。 */
  micMode?: MicMode;
  onMicMode?: (mode: MicMode) => void;
  /** 麦克风输入处理（回声消除 / 自动增益 / 降噪方式）。 */
  micProcessing?: MicProcessingOptions;
  onMicProcessingChange?: (next: MicProcessingOptions) => void;
  micStatus?: MicRuntimeStatus;
  rnnoiseEnabled?: boolean;
  onMicRetry?: () => void;
  /** 是否允许自动开麦（进服/重连静默恢复的总开关）。 */
  autoMicEnabled?: boolean;
  onAutoMicEnabledChange?: (enabled: boolean) => void;
  /** 进服/重连时是否恢复上次开麦状态。 */
  restoreMicState?: boolean;
  onRestoreMicStateChange?: (enabled: boolean) => void;
  /** 按住说话时是否正按着（仅 ptt 模式有意义）。 */
  pttHeld?: boolean;
  onPttHold?: (held: boolean) => void;
  /** 浏览器是否已具备语音编解码能力（WebCodecs），否则语音不可用。 */
  audioReady?: boolean;
  /** 麦克风增益（0–2），默认 1。 */
  micGain?: number;
  onMicGain?: (v: number) => void;
  /** 扬声器总音量（0–2），默认 1。 */
  outputGain?: number;
  onOutputGain?: (v: number) => void;
  /** 本机麦克风设备 ID（仅客户端）；空串表示系统默认。 */
  micDeviceId?: string;
  onMicDeviceChange?: (id: string) => void;
  /** 本机扬声器设备 ID 与当前环境是否支持切换。 */
  outputDeviceId?: string;
  outputDeviceSupported?: boolean;
  onOutputDeviceChange?: (id: string) => void;
  /** 成员个人音量（按 uid 记，0–2，0 = 单独静音）。 */
  volumes?: Record<string, number>;
  onMemberVolume?: (member: Member, v: number) => void;
}

export interface ChatViewProps {
  chat: ChatLine[];
  chatMore: boolean;
  chatBusy: boolean;
  onLoadMoreChat: () => void;
  onSay: (text: string) => boolean;
  /** 戳一戳时发送的自定义文案；空串则用默认的「戳了你一下」。 */
  pokeText?: string;
  onPokeText?: (v: string) => void;
  /** 完整的实时聊天行（含私聊），好友抽屉按人筛私聊用。 */
  allChat?: ChatLine[];
  /** 给本服务器上的某个人发私聊（官方客户端认的服务器文本消息）。 */
  onPrivately?: (clientId: number, text: string) => void;
  /** 桌面通知开关当前是否开启。 */
  notifyOn?: boolean;
  /** 浏览器是否支持桌面通知。 */
  notifySupported?: boolean;
  /** 当前通知权限状态，用于在设置页给出清晰提示。 */
  notifyPermissionState?: NotificationPermission | 'unsupported';
  /** 切换桌面通知（打开时会申请浏览器权限）。 */
  onToggleNotify?: () => void;
}

export interface FilesViewProps {
  /** 会话文件令牌；没连上时为空串。文件字节与写操作都靠它鉴权。 */
  fileToken?: string;
  /** 最近一次收到的目录列表（由 App 的 onFiles 推来）。 */
  files?: FilesMessage | null;
  /** 向网关要某个频道、某个路径的文件列表。 */
  onListFiles?: (cid: number, path: string) => void;
}

export interface AccountViewProps {
  account: AccountState;
  /** 上传 / 更换 myTeamSpeak 账号头像（文件选择后交给 account.ts 压图并 POST）。 */
  onAvatarChange?: (file: File) => void | Promise<void>;
  /** 删除 myTeamSpeak 账号头像。 */
  onAvatarRemove?: () => void | Promise<void>;
  /** myTeamSpeak 好友列表（云聊天入口）。 */
  friends?: ContactsMessage;
  /** 云聊天连接状态。 */
  cloud?: CloudState;
  /** 当前打开的好友会话；没打开是 null。 */
  cloudChat?: CloudChat | null;
  /** 云聊天的一次性提示（发送失败等），可为空。 */
  cloudNotice?: string | null;
  onCloudConnect?: () => void;
  onCloudDisconnect?: () => void;
  onCloudOpen?: (friend: Friend) => void;
  onCloudSend?: (roomId: string, text: string) => void;
  onCloudHistory?: (roomId: string) => void;
  onDismissCloudNotice?: () => void;
  onAccountLogout?: () => void;
  onAccountRefresh?: () => void;
}

export interface StreamViewProps {
  /** 开播时是否自动在当前频道发一条直播提示（含观看链接）。 */
  liveNotifyOn?: boolean;
  /** 切换开播聊天提示。 */
  onToggleLiveNotify?: () => void;
  /** 串流状态：自己在共享什么 / 正在看谁。 */
  stream?: StreamState;
  /** 网页直播（LiveKit）里正在播的人，用来点亮成员行的「直播中」。 */
  webLive?: WebLivePublisher[];
  /** 开始共享屏幕。 */
  onShareScreen?: () => void;
  /** 用网页直播开播（主播只上行一路，适合人多时）。带清晰度档位。 */
  onShareLive?: (clarity: LiveClarity) => void;
  /** 停止自己的共享。 */
  onStopShare?: () => void;
  /** 火山引擎画面容器挂载回调（SDK 渲染用）。 */
  onVolcMount?: (el: HTMLElement | null) => void;
  /** 观看某个成员的直播。 */
  onWatch?: (clientId: number) => void;
  /** 停止观看。 */
  onStopWatch?: () => void;
}

export interface RecoveryViewProps {
  recovering?: boolean;
  onReconnect?: () => void;
}

export interface ServerHomeProps {
  state: State;
  server: ServerViewProps;
  channel: ChannelViewProps;
  voice: VoiceViewProps;
  chat: ChatViewProps;
  files: FilesViewProps;
  account: AccountViewProps;
  stream: StreamViewProps;
  recovery: RecoveryViewProps;
}
