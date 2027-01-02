# 回响 · 网页前端

React 18 + TypeScript + Vite + [Semi Design](https://semi.design)。构建产物输出到 `dist/`，单独托管在 CloudBase（https://ts.xinmouren.cn）。

## 开发

```bash
pnpm install
pnpm dev             # http://localhost:5173，/ws 反代到 127.0.0.1:8080
```

本地先启动网关，再启动 Vite。开发模式未指定 `VITE_GATEWAY_ORIGIN` 时，`vite.config.ts` 将 `/ws`、`/auth`、`/files`、`/server-banner`、`/avatar`、`/account` 代理至 127.0.0.1:8080。当前代理表不含 `/rtc` 和 `/server/`，联调直播或服务器设置时需补齐代理，或指定允许当前来源的网关。

`gatewayOrigin.ts` 在生产构建未指定网关时回退到 `https://ts.server.xinmouren.cn`。可通过 `VITE_DIRECT_SERVER` 配置登录后直连的服务器。分享链接优先，普通登录则在身份就绪后自动尝试一次。

```bash
pnpm run build       # tsc 类型检查 + 打包到 dist/
```

## 结构

```
src/
  main.tsx                 入口（生产构建下注册 Service Worker）
  App.tsx                  六个业务 Hook 组合、事件分派、页面切换
  hooks/
    contracts.ts           GatewayHandlers 业务分派契约
    useGateway.ts          WebSocket、服务器快照、频道和成员操作、连接意图
    useRecovery.ts         Recovery 实例、断线恢复及浏览器恢复事件
    useVoice.ts            采集、播放、降噪、设备、增益、PTT 与资源释放
    useChatHistory.ts      频道/私聊、历史分页、通知和戳一戳
    useAccount.ts          账号、云书签、好友、云聊天
    useStream.ts           串流与直播生命周期、深链
  protocol.ts              网关协议类型、本地存储、频道树工具
  gateway.ts               WebSocket 封装（含口令认证、账号/书签/好友消息）
  account.ts               账号错误码、头像裁切与 HTTP 上传/删除
  notify.ts                桌面通知：权限申请与弹通知（Notification API）
  files.ts                 文件字节：HTTP 下载/上传（列表命令仍走 gateway.ts）
  chatHistory.ts           频道聊天历史：IndexedDB，300 条 / 90 天
  stream.ts                WebRTC 点对点共享和网页直播，按网关返回的 provider 选择服务
  weblive.ts / volcrtc.ts  直播令牌、状态上报与火山引擎 RTC 适配
  clientSettings.ts        Windows 桌面设置接口
  audio/devices.ts         音频设备选择
  talking.ts               谁在说话：按语音帧的实际音量判读（静音帧不算）
  presence.ts              成员进出提示：对比前后两帧快照里我所在频道的成员
  ui.ts                    头像来源逐级回退、首字母、稳定配色
  styles.css               全局样式
  audio/
    context.ts             共用 AudioContext
    gain.ts                增益换算
    cues.ts                进出频道提示音（Web Audio 合成，无音频文件）
    player.ts              下行：每人一个 AudioDecoder，Web Audio 排程播放
    mic.ts                 上行：MicSender，AudioWorklet 攒 20ms → 自动人声检测 → AudioEncoder 编 Opus
    capture-worklet.js     采集用的 worklet（纯 JS，不能写 TS）
    mic-processing.ts      降噪方式、偏好迁移、媒体约束、实际降噪判定与错误分类（纯逻辑）
    mic-input.ts           统一创建麦克风输入图（通话 / 试听共用约束与可选 RNNoise 节点）
    mic-gate.ts            主线程发送许可（会话 / 发言编号）
    mic-timing.ts          编码时间戳步长常量
    mic-vad.ts             自动模式门限与尾音（纯函数）
    rnnoise/
      manifest.ts          与 tools/rnnoise/manifest.json 对齐的锁定清单
      loader.ts            同源 WASM 获取、摘要/大小/MIME 校验、限时、并发去重、失败清缓存
      probe.ts             导入导出、ABI、帧长、内存区间与静音自检（_initialize 后）
      rnnoise-worklet.js   AudioWorklet：持有实例、480 点适配、缩放、重置、一次性故障通知
      rnnoise.wasm         受控二进制资产（14,801,219 字节，摘要见清单）
  components/
    ConnectPage.tsx        登录 / 游客连接：地址、昵称、密码、口令、最近连接；云书签
    ServerHome.tsx         页面布局、移动端导航、弹窗协调
    serverHomeProps.ts     server/channel/voice/chat/files/account/stream/recovery 分组 Props
    channel/              ChannelRail、ChannelTree、ChannelItem、MemberRow、频道/成员弹窗、ServerInfo、ServerEvents、ShareDialog、UserCard
    chat/                 ChatPanel、ChatHeader、MessageList、MessageItem、ChatComposer、EmojiPicker、ChatAttachment、FriendsPanel
    files/                FilesPanel、useTransferSignal（会话切换取消传输）
    voice/                VoiceControls、VolumePopover、AwayPopover、LatencyChart、MicTestPanel、StreamPanel、LiveConfirmDialog
    settings/             SettingsPage、ClientSettingsSection、ServerSettingsDialog、设置态 Hook
    MemberAvatar.tsx      服务器内成员头像（含直播态）
    UserAvatar.tsx        圆形头像：多地址逐级回退，最后是首字母
    PeekGuard.tsx         登录页「捂眼」动画
```

### 核心模块协作

App 在顶层先初始化 Gateway、Recovery 和账户的状态，再装配六个业务 Hook。每项状态仍只有一个所有者。类型化回调引用由 App 的 layout effect 更新，网关的普通 effect 在回调就绪后开始连接；账号、语音、聊天、直播事件分派给对应模块。服务器快照的 ref/React 状态统一通过 commitState 提交（清理过程中有意分开的更新顺序保持原样）。

ServerHome 只组合功能区域；聊天草稿和上传在 ChatComposer，滚动、尺寸观察与清理在 MessageList，浏览器键盘 PTT 在 VoiceControls，频道和设置操作在各自目录。保留原 CSS 类、DOM 层级、存储 key 和通信协议；不改变现有音频处理算法。测试探针依赖的源码锚点迁移到 useVoice 与 ChannelItem。

## 语音是怎么走的

浏览器打不开 UDP，所以语音经过网关中转，但**不转码**：

```
麦克风 → AudioWorklet（每 960 采样 = 20ms）
       → AudioEncoder('opus', 48kHz, mono)
       → WebSocket 二进制 [1][codec][opus…]
       → 网关原样塞进 TS 的 UDP 包
```

下行反过来：`[2][codec][clientId:2][opus…]` → 每个说话人一个 `AudioDecoder` → `AudioBufferSourceNode` 按时间排程。

几个必须这么写的点：

- **每人一个解码器**。混在一起解会把时间戳搞乱，而且一个人断线不该影响别人。
- **排程要兜底**。`when` 落后当前时间超过 0.4 秒就重新对齐，否则一次卡顿会让延迟永久累积。
- **worklet 必须连到 destination** 才会被驱动，中间垫一个 `gain=0` 的节点，不然麦克风会从扬声器放出来。
- **OpusHead 那 19 字节不能省**，WebCodecs 的 opus 解码器没有它就报配置错误。

### 降噪方式与输入图

「设置 → 语音 → 输入处理」的降噪方式是三选一（`off` / `native` / `rnnoise`），默认 `native`；回声消除、自动增益仍独立开关。构建开关 `VITE_RNNOISE_ENABLED=true` 只决定是否展示 AI 选项，不会改变默认值；关闭时已保存的 `rnnoise` 偏好继续保留，开麦时按自动回退处理并说明原因。

```
关闭 / 浏览器降噪：媒体源 →（可选输入 Gain）→ capture-worklet → 零增益 → 输出
AI 降噪（RNNoise）：媒体源 → rnnoise-worklet →（输入 Gain）→ capture-worklet → 零增益 → 输出
试听：媒体源 → 与通话相同的可选 RNNoise 节点 → 分析器 →（可选监听增益）→ 输出
```

- **约束**：`buildAudioConstraints()` 生成。AI 模式严格请求 `noiseSuppression: { exact: false }`，启动后必须由 `track.getSettings().noiseSuppression === false` 核验（`verifyNativeNoiseOff()`），无法核验或返回 `true` 时拒绝叠加模型。`native` 维持原布尔请求。
- **偏好迁移**：只保留一个真值 `noiseMode`。旧 `noiseSuppression: false` → `off`，旧 `true` 或缺失 → `native`；合法 `noiseMode` 优先于旧字段；未知值绝不解释为 AI。写回 localStorage 时同时生成兼容布尔值 `noiseSuppression = noiseMode !== 'off'`，该兼容值不会直传给 AI 采集。
- **用户选择与实际状态分离**：`MicRuntimeStatus` 含 `phase`（`idle` / `preparing` / `active` / `fallback` / `failed`）、`preferredMode`、`effectiveMode`、`reason` 与 `surface`（`call` / `test`），文案由 `describeMicStatus()` 统一生成，试听不覆盖通话状态。
- **加载**（`rnnoise/loader.ts`）：仅在用户已手动选 AI 且真正开始采集或试听时按需加载；校验 HTTP 状态、拒绝 HTML、校验 WASM 魔数 / 固定大小 / SHA-256，MIME 为 `application/wasm` 时尝试 `compileStreaming`（保留克隆字节做摘要校验），流式失败再字节编译一次。同一 URL+版本并发去重，失败清掉失效 Promise；默认 3 秒超时只让当前调用失效，底层任务仍可复用。
- **运行时**（`probe.ts` 与 `rnnoise-worklet.js`）：产物是 WASI reactor，实例化后先调用 `_initialize()`；仅实现清单中的 4 个导入（`fd_prestat_get` / `fd_prestat_dir_name` 返回 `EBADF`，`random_get` 实际写内存且越界返回 `EFAULT`，`proc_exit` 直接抛错），未知导入直接拒绝。主线程探测与 Worklet 构造都会校验 ABI 版本、480 帧长、指针/对齐/区间并跑一帧静音自检。主线程探测必须用异步 `WebAssembly.instantiate`：产物初始内存约 14.4 MB，Chrome 禁止主线程同步 `new WebAssembly.Instance` 实例化超过 8 MB 内存的模块；Worklet 内不受此限制。
- **480 点适配**：浏览器回调块长可变（常见 128），处理器用固定 480 点 `input` / `readyOutput`，每消费一个旧输出位置就写入一个新输入，满 480 调一次模型。前 480 点输出为适配缓冲的静音，固定引入 10 ms 调度延迟；模型内部延迟另计。缩放只在 `rnnoise-worklet.js` 一层完成：输入 `*32768` 限幅到 `[-32768, 32767]`，输出 `/32768` 并限幅到 `[-1, 1]`；非有限输入按 0 计并累计次数。用户音量仍由后续 Gain 调整。
- **模型 API**：`tools/rnnoise/hx_rnnoise.c` 提供 `hx_abi_version` / `hx_frame_size` / `hx_create` / `hx_destroy` / `hx_input_ptr` / `hx_output_ptr` / `hx_process` / `hx_reset`；`hx_process` 返回语音概率（错误返回 -1），检测门限仍用现有 RMS，不使用模型概率开关麦克风。`hx_reset` 调用 `rnnoise_init(state, NULL)`，W02 已验证与新实例逐点一致。
- **生命周期**：`MicSender` 初始化期间默认禁发，全部守卫装好后按当前说话方式一次性激活；`capture-worklet` 与降噪器通过控制消息传递会话 / 发言编号（`epoch`），松键、闭麦、静音、切换设备或处理器故障时同步关本地发送许可并清空 480 点适配缓冲、960 点残块、编码器旧输出，迟到批次不会进入 `gateway.voice`。每次新发言前重置降噪状态；闭麦时停止吸收输入。
- **切换与回退**：闭麦时改设置只保存；开麦中切换先在不影响旧图的前提下预加载，再停旧建新（同一时间最多一张有效图）。模型、资源或版本错误保留旧图或回退浏览器降噪，不更换用户所选设备；运行中 `processor-error` 仅在故障实例确为 `rnnoise` 时尝试一次同设备浏览器降噪（必须核验为开启），否则安全闭麦。用户主动切到关闭 / 浏览器降噪失败时不会擅自重启 AI。
- **试听**：`MicTestPanel` 复用同一 `createMicInput`，分析器与监听都取处理后输出，保持低初始音量与默认不监听；所有等待点可取消，晚到流立即停止；试听不构造 `MicSender`，不调用任何网关语音接口。

### 说话方式

控制条上的三档决定「这一帧要不要发」：

- **自动**（默认）：`mic.ts` 按帧算 RMS，超过 `VAD_THRESHOLD = 0.015` 记为在说话，之后 `VAD_TAIL_MS = 600` 内继续发；安静时只监听、不编码，不占上行带宽，也不往服务器丢静音包。
- **常开**：一直发。
- **按住说话**：按住按钮或空格才发，松手时把 worklet 静音。
- 选择存在 `huixiang.micMode`。自动模式要一直听，所以 worklet 不会静音，只是不编码。
- 头像点亮的门槛是另一个常量 `TALK_LEVEL = 0.045`，只管显示，跟发不发无关。

> 可在服务器设置界面选择说话方式。`useVoice.ts` 提供说话模式和 PTT 回调，App 负责组合。

## 浏览器要求

| 能力 | 需要 |
|---|---|
| 语音 | WebCodecs（`AudioDecoder` / `AudioEncoder`）：Chrome/Edge 94+、Firefox 130+、Safari 26+（iOS 26+） |
| AI 降噪（RNNoise） | 额外需要 WebAssembly、AudioWorklet、48 kHz AudioContext、安全上下文；单线程、无 SIMD 要求。不满足时保留关闭 / 浏览器降噪 |
| 文字、频道 | 任何现代浏览器 |

不支持 WebCodecs 时页面顶部会提示，文字和频道功能照常可用。

## 本地存储

| 键 | 存什么 |
|---|---|
| `huixiang.identity` / `huixiang.identity.guest` | 常规与游客连接分别使用的本地身份，清除后可能失去原身份对应的权限 |
| `huixiang.accountLogin` | 勾选「记住密码」后保存的邮箱和密码，使用可逆 Base64 编码 |
| `huixiang.token` | 访问口令（仅当网关要求时） |
| `huixiang.nickname` | 上次用的昵称 |
| `huixiang.recent` | 最近连过的地址，最多 8 条 |
| `huixiang.micGain` / `huixiang.volumes` | 麦克风增益、按 uid 记的成员音量 |
| `huixiang.micMode` | 说话方式：`auto` 自动（默认）/ `open` 常开 / `ptt` 按住说话 |
| `huixiang.micProcessing` | 输入处理：`echoCancellation`、`autoGainControl`、`noiseMode`（`off` / `native` 默认 / `rnnoise`），并写回兼容旧版的 `noiseSuppression` 布尔值；存储失败时本次内存设置仍生效并提示 |
| `huixiang.pokeText` | 戳一戳时发送的自定义文案（留空用默认「戳了你一下」，最长 60 字） |
| `huixiang.notify` | 桌面消息通知开关（`1` 开 / `0` 关；真正的权限在浏览器站点设置里） |
| `huixiang.liveNotify` | 开播时是否在频道发一条带观看链接的直播提示（`0` 关，未设置按开处理） |

「记住密码」和「记住登录」相互独立。`ConnectPage.tsx` 在登录成功后按勾选状态保存凭据，取消勾选即删除本地记录。`account.ts` 使用 HttpOnly Cookie 恢复网关会话。第三方绑定还会在网关数据库中保留加密的登录快照。详见[隐私说明](PRIVACY.md)。

## 测试脚本

`test/shot.mjs` 用本机 Edge 的 headless 模式 + CDP 打开页面、执行一段脚本、截图、收集控制台报错：

```bash
node test/shot.mjs http://127.0.0.1:8080/ shot.png 3000 "document.title"
```

配合网关仓库的 `gateway/test/listen.mjs` 可以验证浏览器真的把声音发出来了（下面命令假设网关仓库与本仓库同级、目录名为 `huixiang-gateway`）：

```bash
# 终端 1：监听端先进同一频道
node ../huixiang-gateway/gateway/test/listen.mjs pi.animal26.site 9987 1 30

# 终端 2：用模拟麦克风打开页面、点开麦克风
FAKE_MIC=1 node test/shot.mjs http://127.0.0.1:8080/ shot.png 3000 "..."
```

`FAKE_MIC=1` 会带上 `--use-fake-device-for-media-stream` 和 `--use-fake-ui-for-media-stream`，不需要真设备也不用点授权。

### 音频自动化测试

```bash
pnpm run lint
pnpm run build
pnpm run test:audio          # rnnoise-config / rnnoise-frames / rnnoise-lifecycle / rnnoise-wasm / recovery
pnpm run test:audio:assets   # 读取 dist，核对带内容哈希的 WASM / Worklet、入口引用与版本号
```

- `test/rnnoise-config.mjs`：偏好迁移与冲突、24 种约束组合、实际降噪判定、错误分类、状态文案（C01–C03）。
- `test/rnnoise-frames.mjs`：480 点适配（F01–F04）与说话方式 / 发送许可 / PTT 规则（L03–L05）。
- `test/rnnoise-lifecycle.mjs`：并发切换、取消、试听互斥与回退（L01、L02、L06、L07、A01）。
- `test/rnnoise-wasm.mjs`：清单与真实 WASM 一致、加载器（去重 / 失败清理 / 摘要 / MIME / HTML / 超时）、真实 WASM 与原生对照（W01）、重置与并行隔离（W02）、无效句柄与导入（W03）。
- `test/rnnoise-assets.mjs`：构建产物 A02 核对，必须在 `pnpm run build` 之后运行。
- `test/recovery.mjs`：既有重连恢复用例（含 60 秒窗口）。

CI（`.github/workflows/ci.yml`）在 `pnpm run build` 后依次运行 `pnpm run test:audio` 与 `pnpm run test:audio:assets`，不依赖真实麦克风、线上身份或外网模型下载。

### RNNoise 构建与清单

- 锁定的上游源码、模型校验值、工具链版本、编译参数、源文件顺序、导入导出列表与 W01/W02 阈值都记录在 [`tools/rnnoise/manifest.json`](tools/rnnoise/manifest.json)，`src/audio/rnnoise/manifest.ts` 是其 TS 镜像；两份由测试核对一致。
- 产物版本 `rnnoise-70f1d25-0a8755f8-abi1` 由上游短号、模型摘要前 8 位与 ABI 版本组成。Vite 输出带内容哈希的 `rnnoise-<hash>.wasm` 与 `rnnoise-worklet-<hash>.js`，入口引用同版本配对；不加入 index.html 预加载，也不加入 `sw.js` 预缓存（只有用户实际选择 AI 后才请求，命中同源运行时缓存后按哈希 URL 区分版本）。
- 复现步骤、为何使用固定 Zig 而非 Emscripten、原生与 WASM 对照数据与许可说明见 [`tools/rnnoise/README.md`](tools/rnnoise/README.md)；第三方声明见 [`public/third-party-notices.txt`](public/third-party-notices.txt)（构建后位于 `dist/third-party-notices.txt`）。
- 模型权重压缩包未附独立许可文本，正式发布前需项目负责人确认再分发条件（开发书 3.2）。
- 本地开发默认构建不展示 AI 选项；要在 `pnpm dev` 里验证，启动前设置环境变量 `VITE_RNNOISE_ENABLED=true`（`.env.production` 已显式开启，生产构建不需额外设置）。

## 账号与头像

连接页默认显示 myTeamSpeak 登录，可切换到游客页签。普通登录成功后进入工作区，可选择云书签或手动填写地址。游客进服会退出当前账号会话。

- 登录后显示账号昵称、邮箱和头像，并拉取云书签和好友列表；点云书签会把地址、昵称和服务器密码填进表单（密码不显示）。
- 头像上传 / 删除在服务器页「设置 → 个人资料」里：`account.ts` 负责裁图（320×320、512 KB 内 PNG）与 `POST /account/avatar`，`ServerHome` 已接入上传 / 更换 / 删除入口，`removeAccountAvatarNow` 也由 `App.tsx` 提供。
- 频道里成员头像优先用服务器头像（`/avatar/<avatarToken>/<id>?v=<flag>`），其次对方公开的 myTS 头像，失败退回首字母；自己登录时优先用账号头像。
- 好友既可查看列表，也能跨服云聊天（Matrix）；登录后连接会带 myTeamSpeak 语音身份，要完全匿名先退出账号。
- **第三方登录**　网关需开启记住登录和对应提供方。登录 myTeamSpeak 后在设置中绑定或解绑 GitHub、QQ、微信。GitHub 使用 `/auth/github`，QQ、微信使用 `/auth/mapay`。`ConnectPage.tsx` 处理授权回调，提示未绑定或登录过期等结果。

## 消息通知

服务器页顶栏「设置」面板里有一个「桌面通知」开关，开着时收到别人的消息会弹一条系统通知，切到别的窗口/标签页也能看见。

- 权限必须在点击开关时申请（浏览器只允许用户手势里调 `Notification.requestPermission`）；被拒绝或不支持（比如用 http 打开非 localhost）会提示，并且开关保持关闭。
- **私聊一律提醒**；频道消息只在页面不在前台、或者消息来自你当前不在的频道时提醒——正盯着当前频道的聊天就不打扰。
- 同一个人/同一个频道的新消息共用一个 `tag`，系统通知里是替换而不是堆一屏；点通知会把页面拉回前台。
- 关掉标签页后不再提醒（Service Worker 只做了壳缓存，没有接入 Web Push），这是当前实现的边界。

## 频道管理

网关与 `tsproto.ChannelEdits` 已实现建 / 删 / 改频道、踢人与封禁、频道排序；`App.tsx` 把 `onCreateChannel`、`onEditChannel`、`onDeleteChannel`、`onKickMember`、`onBanMember` 等回调传给了服务器页。`ServerHome` 已接入**新建 / 编辑 / 删除频道**（表单含名称、描述、父频道、类型、编解码、音质、人数上限、密码，新建时也可设置图标）、**踢人 / 封禁**、**上移 / 下移排序**。

## 成员进出提示

有人进入或离开你当前所在的频道时，右下角弹出一条提示，并配一声进 / 离提示音。纯前端实现：对比网关每 120ms 推送的快照里的频道成员即可，不额外请求服务器。只有你自己已经进入频道后才提示（首次进频道、自己换频道都不误报）。

## 功能现状

**已接入服务器页（`ServerHome`）**：频道列表（图标、密码锁、分隔符、折叠、按频道/成员搜索、双击进入含频道密码）、频道管理（新建 / 编辑 / 删除）、频道描述与在线人数、成员列表（说话状态、离开、直播中、资料卡、单人音量）、频道文字与历史翻页、「设置」里的桌面通知与说话方式三档切换（自动 / 常开 / 按住说话）、暂离（Away）、麦克风/扬声器音量、屏幕共享（WebRTC）与观看直播、频道文件（`FilesPanel`）、好友与云聊天（`FriendsPanel`）、戳一戳（成员资料卡右上角）、离开服务器。

**尚未接入界面**　移动其他成员到频道、摄像头共享。

**其他入口**　`SettingsPage.tsx` 管理音频设备、麦克风测试、输入处理（回声消除 / 自动增益 / 降噪方式及实际状态与重试）、进服开麦偏好和账号绑定。桌面壳内还可通过 `ClientSettingsSection.tsx` 配置全局快捷键、说话浮窗和更新。

> 说明：旧版 `ServerPage` 时代的私聊面板已合并进「好友」抽屉——对方在线走服务器私聊，离线走云端聊天（Matrix）。

## 文件是怎么走的

文件区可浏览、下载、上传、新建文件夹、改名、删除（写操作都带确认）。列表命令走 WebSocket，字节走 HTTP：

```
GET /files/download ──▶ 网关 ──ftinitdownload + TCP 30033──▶ TS 服务器
POST /files/upload  ──▶ 网关 ──ftinitupload  + TCP 30033──▶ TS 服务器
                              （文件本来就在服务器的频道文件区里）
```

- 下载用 `fetch` + `ReadableStream` 一块块读，进度是真的，中途断线立刻能发现（比 `res.blob()` 强）。
  攒够之后交给一个 `<a download>` 存盘。
- 端点要带 `X-File-Token`，值来自状态快照里的 `fileToken`——它代表这次会话，断开就作废。
- 开发模式下 `/files` 和 `/server-banner` 也要反代到网关（见 `vite.config.ts`），否则会打到 vite 自己。
- 上传 / 新建文件夹 / 改名 / 删除分别走 `POST /files/upload`、`POST /files/mkdir`、`POST /files/rename`、`DELETE /files`，同样带 `X-File-Token`；上传遇到同名文件会返回 `409`，前端弹确认后再带 `overwrite=1` 重传。
