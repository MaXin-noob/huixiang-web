<div align="center">

# 回响 · 网页版

**无需下载、无需安装 TeamSpeak 官方客户端——打开浏览器，就能直接连上服务器。**

在浏览器里完成语音、频道、文字聊天、文件互传和屏幕共享，像用原生客户端一样自然地待在服务器里。

[![License](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
[![React](https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Semi Design](https://img.shields.io/badge/UI-Semi%20Design-0064fa?style=flat-square)](https://semi.design/)

[Web 前端](https://github.com/MaXin-noob/huixiang-web) · [回响网关](https://github.com/MaXin-noob/huixiang-gateway) · [Android 客户端](https://github.com/youareanimal/huixiang) · [开发文档](FRONTEND.md) · [隐私说明](PRIVACY.md)

</div>

---

## ✨ 为什么选择回响

TeamSpeak 的语音和频道体验很好，但先把官方客户端装好、配置好，往往已经劝退了一半人。回响把整套体验搬进浏览器：

| | |
| :--- | :--- |
| **🌐 浏览器即用**<br>不需要下载安装，打开网页、填入服务器地址和昵称就能连上。换电脑、借用设备也一样方便。 | **🎙️ 完整语音体验**<br>双向 Opus 语音、自动人声检测、麦克风 / 扬声器静音与音量调节，常用操作不用离开页面。 |
| **💬 不止语音**<br>频道聊天、图片粘贴、文件互传、好友私聊与云书签，一个页面完成日常协作。 | **🖥️ 屏幕共享**<br>通过 WebRTC 直接分享屏幕，支持观看、开播、全屏与静音；人数多时还可用 SFU 网页直播。 |
| **📁 文件在服务器上**<br>浏览、上传、下载和管理 TeamSpeak 服务器文件区，和其他客户端看到的是同一批文件。 | **📱 桌面与手机**<br>桌面浏览器、移动端浏览器都能用，还可以安装为 PWA，随时像应用一样打开。 |

> **游客也能用。** 填写昵称和服务器地址即可进服。登录 myTeamSpeak 后可同步云书签、好友和账号头像。网关启用第三方登录时，可先在设置中绑定 GitHub、QQ 或微信，之后用已绑定的账号登录。

## 🧩 功能一览

### 🎧 语音与频道

- 双向 Opus 语音；支持「自动 / 常开 / 按住说话」三种说话方式，安静时不发送、不占上行。
- 可选择输入设备、测试麦克风，调整回声消除、自动增益、降噪方式（关闭 / 浏览器降噪 / AI 降噪 RNNoise）和进服开麦行为。浏览器支持时还可切换输出设备。麦克风与扬声器可分别静音和调节音量。
- 频道树展示、折叠、按频道或成员搜索、频道图标与受保护的频道；双击即可进入。
- 管理员可在权限允许时新建、编辑、删除频道并调整同级排序。
- 成员列表展示头像、说话状态、暂离与直播状态；成员资料卡可查看频道、身份组并单独调节音量。
- 支持暂离留言、戳一戳、成员进出提示音，以及踢出频道 / 服务器、封禁等成员管理操作（按服务器权限裁决）。

### 💬 文字聊天与通知

- 频道文字聊天：Enter 发送、Shift+Enter 换行，支持表情输入。
- 输入框支持 **Ctrl+V 粘贴图片**，也支持通过按钮发送图片与附件；图片可直接预览，其他文件以卡片展示并可下载。
- 本地保存频道聊天记录，滚动到顶部可继续翻页查看历史。
- 桌面通知：收到私聊或重要频道消息时，即使页面不在前台也能收到系统提示。
- 服务器事件面板：按时间线查看本会话内的成员进出与频道切换记录。

### 📁 频道文件

- 浏览、下载、上传、新建文件夹、改名、删除频道文件区里的文件。
- 文件保存在 TeamSpeak 服务器上，与官方客户端、Android 客户端看到的是同一批文件。
- 中文等非 ASCII 文件名在上传时会自动转换为英文名，避免服务器报错。
- 上传、删除、改名等写操作带二次确认，并按服务器权限裁决。

### 🖥️ 屏幕共享与网页直播

- 通过 WebRTC 与对方直连共享屏幕，既能观看别人的分享，也能自己开播；支持全屏与静音。
- 点对点为 mesh 传输：观看人数越多，发布者的上行带宽占用越高。
- 网页直播可选择清晰度，主播只上行一路，同频道成员可按人选择观看。网关决定使用 LiveKit 或火山引擎 RTC。

### 👤 账号、好友与云书签

- **游客模式**：无需注册或登录，填写昵称即可进入；游客使用独立的本地身份，不展示账号相关内容。
- **myTeamSpeak 登录**：登录后可使用云书签、好友列表、账号头像与服务器同步身份；支持记住登录。
- 云书签：登录后读取账号的服务器书签，点击一条即可自动填入连接信息。
- 好友与私聊：好友在线时走服务器私聊；离线时可使用云端聊天（仅登录账号可见）。
- 成员头像按「账号 → 服务器 → 云端 → 首字母」逐级回退，兼顾不同服务器与账号状态。

### 📱 其他

- 可安装为 PWA，添加到桌面或手机主屏；支持移动端响应式布局。
- 图片缓存到本机浏览器，重复查看更快。
- 可随时主动离开服务器，之后再次连接。

> **当前边界**　摄像头共享暂未接入界面。语音需要浏览器支持 WebCodecs。点对点共享时，观众越多，主播需要的上行带宽越大。窄屏下可在频道栏与聊天区之间切换。

### 语音降噪（AI / RNNoise）

「设置 → 语音 → 输入处理」里的**降噪方式**提供三档，默认仍是**浏览器降噪**：

| 选项 | 行为 |
| :--- | :--- |
| 关闭 | 不再向浏览器请求降噪处理，驱动或耳机自身的处理不受影响 |
| 浏览器降噪（默认） | 沿用浏览器提供的降噪，适合日常通话 |
| AI 降噪（RNNoise） | 在本机 CPU 上运行预训练模型，尝试压低风扇、空调等持续背景声，可能增加耗电和少量延迟 |

使用要点：

- **只在手动选择后启用**。首次使用、升级旧设置或未手动选过 AI 时不会下载模型；只有选择「AI 降噪（RNNoise）」后，开麦或试听才会按需加载 WASM（约 14.8 MB）。
- **先试听再通话**。可在同一设置页打开麦克风测试试听处理后效果；试听不上传语音，也不占用通话状态。
- **自动回退不影响偏好**。模型加载失败、版本不匹配、无法关闭浏览器降噪或处理异常时，页面会说明原因并尽量安全回退到浏览器降噪；无法确认回退安全时保持闭麦，可点「重试 AI」或改回其他模式。
- 回声消除与自动增益仍独立开关；AI 模式会严格要求关闭浏览器降噪，避免两层降噪叠加削弱轻声。
- 想改回：在同一位置选择「浏览器降噪」或「关闭」即可，立即生效并保存。
- 构建开关：只有设置 `VITE_RNNOISE_ENABLED=true` 的构建才展示 AI 选项（`.env.production` 已开启，关闭时已存的 AI 偏好会保留并回退说明）。模型在本机运行，详见[隐私说明](PRIVACY.md)与[第三方声明](tools/rnnoise/THIRD_PARTY_NOTICES.md)。

## 🚀 快速开始

### 在浏览器中使用

1. 访问由你信任的运营方提供的回响网页地址（也可以按下方说明自行部署）。
2. 在连接页按提示填写 TeamSpeak 服务器地址、昵称等连接信息，选择「以游客身份进入」，或登录 myTeamSpeak 账号后进入。
3. 进入服务器和频道后，即可使用语音、文字聊天、文件与屏幕共享；桌面端和移动端的操作方式一致。

> 语音功能需要浏览器支持 WebCodecs；推荐使用最新版 Chrome / Edge，其他现代浏览器也可使用频道、文字、文件等功能。

### 本地运行

```bash
pnpm install
pnpm dev
```

开发前请先在本地启动回响网关；开发模式会把网关请求转交给本地网关处理。更多实现细节见 [FRONTEND.md](FRONTEND.md)。

### 构建与校验

```bash
pnpm run lint
pnpm run build
pnpm run test:audio          # 配置迁移、帧适配、生命周期、真实 WASM 对照与重连
pnpm run test:audio:assets   # 需在 build 之后运行：核对 dist 中的 WASM / Worklet 与清单
```

构建会执行 TypeScript 类型检查并输出静态文件到 `dist/`。本仓库只包含 Web 前端，自建时还需要搭配独立的回响网关；服务端部署与自建配置请参考 [huixiang-gateway](https://github.com/MaXin-noob/huixiang-gateway) 仓库的部署文档。

### CloudBase 静态发布

GitHub Actions 只做校验。发布前在干净、已同步的 `main` 上运行 `pnpm install --frozen-lockfile`、`pnpm run lint` 和 `pnpm run build`。任一步失败就停止，避免上传旧产物。核对 `dist/index.html` 引用的主脚本包含当前提交短号。

获得发布授权后，使用已登录的 CloudBase CLI 执行 `tcb app deploy --framework static --output-dir dist --cwd <前端仓库绝对路径>`。目标环境、应用和路径由 `cloudbaserc.json` 指定，自建时请先替换为自己的配置。CLI 只上传本地 `dist/`，无需云端流水线。每次正式发布前递增 `package.json` 的 `version` 并在 `src/release-notes.ts` 首部新增对应版本的用户可见更新记录。发布后核对线上首页引用的脚本和 Web 版本号。

## 🧱 项目结构

前端使用 React 18、TypeScript、Vite 与 Semi Design，构建产物是可以直接静态托管的单页应用。回响网关与 TeamSpeak 协议实现位于独立仓库。

```text
huixiang-web/
├─ .github/                  CI 配置
├─ src/                      前端源码
│  ├─ components/            页面与交互组件（连接页、服务器页、文件、好友、串流等）
│  ├─ audio/                 语音采集、降噪、解码、播放与提示音
│  │  └─ rnnoise/            RNNoise 运行时：清单、加载校验、探测、Worklet 与 wasm 资产
│  ├─ App.tsx                应用根组件：连接生命周期、账号、语音与串流状态
│  ├─ gateway.ts             与回响网关的 WebSocket 通信
│  ├─ protocol.ts            前后端消息类型、本地存储、频道树工具
│  ├─ stream.ts              屏幕共享（WebRTC）
│  ├─ chatHistory.ts         本地频道聊天历史（IndexedDB）
│  ├─ files.ts               频道文件的 HTTP 下载与上传
│  ├─ account.ts             账号、头像与个人资料相关请求
│  ├─ notify.ts              桌面通知
│  ├─ presence.ts            成员进出提示
│  ├─ talking.ts             基于语音帧的说话状态判读
│  ├─ styles.css             全局样式
│  └─ ...
├─ public/                   图标、PWA manifest、Service Worker
├─ tools/rnnoise/            RNNoise 锁定源码、适配层、构建脚本与原生对照
├─ test/                     浏览器端 E2E 验证脚本与音频自动化测试
├─ index.html
├─ vite.config.ts
├─ tsconfig.json
├─ eslint.config.js
├─ package.json
├─ FRONTEND.md               前端开发与实现说明
├─ PRIVACY.md                隐私说明
└─ LICENSE
```

## 🌐 浏览器支持

| 能力 | 需要 |
| :--- | :--- |
| 语音 | 支持 WebCodecs（`AudioEncoder` / `AudioDecoder`）的现代浏览器，推荐最新版 Chrome / Edge |
| AI 降噪（RNNoise） | 除语音能力外还需 WebAssembly、AudioWorklet、48 kHz 音频上下文与安全上下文（HTTPS / localhost）；不满足时保留关闭 / 浏览器降噪两种路径 |
| 频道、文字、文件、屏幕共享 | 现代桌面或移动浏览器 |
| 安装为应用 | 支持 PWA 的浏览器 |

如果浏览器不支持 WebCodecs，页面会给出提示；文字、频道、文件等功能仍然可用。

## 🔐 隐私说明

勾选「记住密码」会将邮箱和密码以可逆编码保存在当前浏览器。绑定第三方账号会在网关保存绑定关系和加密的登录快照。频道消息保存在本机，启用历史服务时网关也会保留记录。选择 AI 降噪时，模型文件从本站同源静态资源加载并在本机运行，原始录音不会发送给模型提供方或第三方。详见[隐私说明](PRIVACY.md)。

## 🤝 参与贡献

欢迎通过 [Issue](https://github.com/MaXin-noob/huixiang-web/issues) 反馈问题，或提交 [Pull Request](https://github.com/MaXin-noob/huixiang-web/pulls) 一起改进回响。

提交代码前建议先：

1. 阅读 [FRONTEND.md](FRONTEND.md)，了解前端结构与实现约定；
2. 运行 `pnpm run lint` 与 `pnpm run build` 确认通过；
3. 保持改动聚焦，不混入无关修改。

## 📦 相关仓库

| 仓库 | 说明 |
| :--- | :--- |
| [huixiang-web](https://github.com/MaXin-noob/huixiang-web) | 本仓库：回响 Web 前端 |
| [huixiang-gateway](https://github.com/MaXin-noob/huixiang-gateway) | 回响网关与 TeamSpeak 协议实现 |
| [huixiang（Android）](https://github.com/youareanimal/huixiang) | 「回响」Android 客户端 |

## 🙏 致谢

- 回响网关中的 TeamSpeak 协议实现移植自开源项目 [PocketTS](https://github.com/korppujauho/pocketts)，感谢原作者 KorppuJauho 的分享。
- 前端构建基于 [React](https://react.dev/)、[Vite](https://vite.dev/) 与 [Semi Design](https://semi.design/) 等开源项目。
- AI 降噪使用 [Xiph RNNoise](https://github.com/xiph/rnnoise)（BSD-3-Clause）及其默认预训练模型，经由 Zig / wasi-libc 编译为 WebAssembly。版权与许可文本见构建产物随附的 [`third-party-notices.txt`](https://ts.xinmouren.cn/third-party-notices.txt) 与 [`tools/rnnoise/THIRD_PARTY_NOTICES.md`](tools/rnnoise/THIRD_PARTY_NOTICES.md)。

## 📄 许可证

本仓库基于 [MIT License](LICENSE) 发布。回响网关与协议实现采用各自的许可证，使用或再分发时请查看对应仓库的许可证与声明。

---

<div align="center">

**[回响 · 网页版](https://github.com/MaXin-noob/huixiang-web)** · 打开浏览器，和朋友们连上服务器。

</div>
