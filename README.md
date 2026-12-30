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
- 可选择输入设备、测试麦克风，调整回声消除、噪声抑制、自动增益和进服开麦行为。浏览器支持时还可切换输出设备。麦克风与扬声器可分别静音和调节音量。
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
```

构建会执行 TypeScript 类型检查并输出静态文件到 `dist/`。本仓库只包含 Web 前端，自建时还需要搭配独立的回响网关；服务端部署与自建配置请参考 [huixiang-gateway](https://github.com/MaXin-noob/huixiang-gateway) 仓库的部署文档。

### CloudBase 静态发布

GitHub Actions 只做校验。发布前在干净、已同步的 `main` 上运行 `pnpm install --frozen-lockfile`、`pnpm run lint` 和 `pnpm run build`。任一步失败就停止，避免上传旧产物。核对 `dist/index.html` 引用的主脚本包含当前提交短号。

获得发布授权后，使用已登录的 CloudBase CLI 执行 `tcb app deploy --framework static --output-dir dist --cwd <前端仓库绝对路径>`。目标环境、应用和路径由 `cloudbaserc.json` 指定，自建时请先替换为自己的配置。CLI 只上传本地 `dist/`，无需云端流水线。发布后核对线上首页引用的脚本和 Web 版本号。

## 🧱 项目结构

前端使用 React 18、TypeScript、Vite 与 Semi Design，构建产物是可以直接静态托管的单页应用。回响网关与 TeamSpeak 协议实现位于独立仓库。

```text
huixiang-web/
├─ .github/                  CI 配置
├─ src/                      前端源码
│  ├─ components/            页面与交互组件（连接页、服务器页、文件、好友、串流等）
│  ├─ audio/                 语音采集、解码、播放与提示音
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
├─ test/                     浏览器端 E2E 验证脚本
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
| 频道、文字、文件、屏幕共享 | 现代桌面或移动浏览器 |
| 安装为应用 | 支持 PWA 的浏览器 |

如果浏览器不支持 WebCodecs，页面会给出提示；文字、频道、文件等功能仍然可用。

## 🔐 隐私说明

勾选「记住密码」会将邮箱和密码以可逆编码保存在当前浏览器。绑定第三方账号会在网关保存绑定关系和加密的登录快照。频道消息保存在本机，启用历史服务时网关也会保留记录。详见[隐私说明](PRIVACY.md)。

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

## 📄 许可证

本仓库基于 [MIT License](LICENSE) 发布。回响网关与协议实现采用各自的许可证，使用或再分发时请查看对应仓库的许可证与声明。

---

<div align="center">

**[回响 · 网页版](https://github.com/MaXin-noob/huixiang-web)** · 打开浏览器，和朋友们连上服务器。

</div>
