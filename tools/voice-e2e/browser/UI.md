# 回响双端语音测试 · ego-browser UI 操作层

本目录只负责通过真实页面控件执行操作。导航、应用状态监听、接收、开麦保护和等待连接结果由控制器负责。

## 导出接口

- `login(page, { nick, host })`：确认页面是回响登录页，要求用户已经勾选协议，切换到「游客登录」，填写并回读昵称与 `host`，最后点击「以游客身份进入」。
  - `host` 必须严格等于 `ts6.xinmouren.cn`。
  - 只接受 1–30 个字符的昵称；绝不代勾协议，也不会使用账号登录按钮。
  - 页面如果已经处于真实账号工作台或直连账号页，直接拒绝操作。
  - 返回 `{ host, nick }`，不等待进服结果。
- `join(page, channelId)`：在频道列表中定位指定正整数频道。
  - 专用测试构建必须给 `.sh-chan` 附加 `data-channel-id={channel.id}`；本层只使用 `.sh-chan[data-channel-id="<id>"]` 属性和真实 UI 操作，不读取 React 内部字段。
  - 桌面宽度模拟双击 `.sh-chan`；`max-width: 767px` 时模拟单击，与前端行为一致。
  - 目标已经是 `.selected` 时不再点击，返回 `{ channelId, name, selected: true, mobile }`。
- `toggleMic(page)`：点击 `.sh-me-actions` 中 `aria-label` 为「开麦」或「闭麦」的实际按钮，不会误点「按住说话」、扬声器或暂离按钮。
- `ptt(page, down)`：`down === true` 时先让当前控件失焦，再向后台页面发送 `Space` 按下，`false` 时释放；只适用于控制器已经切到 PTT 模式、未打开设置页且麦克风已开的情况。
- `screenshot(page, path)`：生成脱敏 PNG 并返回绝对路径。只写 `.png`，拒绝相对路径以及 `public/`、`dist/`。

## 源码依据与版本差异

- `src/components/ConnectPage.tsx` 在 `main` 与 RNNoise 工作区一致。登录页签为 `role:tab[name="游客登录"]`，游客昵称是 `#nick`，地址是 `#addr`，提交按钮文案是「以游客身份进入」，协议位于 `.login-agree input[type="checkbox"]`。
- `main` 和 RNNoise 的 页面仍保留（频道节点在 ChannelItem，语音控制在 VoiceControls） `.sh-chan`、`.sh-me-actions` 与开关麦 `aria-label`。RNNoise 只增加麦克风状态展示和设置项，没有改变这些选择器。
- RNNoise 的 PTT 键盘监听在设置页或服务器设置页打开时不激活，焦点位于按钮或输入控件时也会跳过按下，且只接受 `e.code === "Space"` 的非重复按下。本层在按下前主动失焦以避开该差异，但不代替控制器判断当前模式。
- 专用 Vite 测试构建为频道按钮附加 `data-channel-id={channel.id}`。正式页面没有该测试属性时，`join` 会明确报找不到频道，不会猜测 DOM 顺序或读取 React 内部字段。

## 截图安全

截图不调用 `page.screenshot({ path })` 直接落盘，而是先校验再写入：

1. 登录页只截 `.login-form`；服务器页只截 `.sh-chat-title` 与 `.sh-me`，不包含成员列表和聊天正文。单页截图只显示当前游客的昵称与开关麦状态以及频道标题；两端各截一张，合起来只包含本轮两位游客信息。
2. 进入采集前在页面内隐藏密码、邮箱、网关口令、头像、最近连接、频道副标题（可能含成员昵称）、所有 `.sh-member` 成员行和浮层。已有敏感区域及浮层的矩形会在最终图中覆盖为纯黑，因此任何其他成员名称都不会进入图片。
3. 用 `page.cdp("Page.captureScreenshot", { clip })` 只取得上述必要矩形，不抓整页。
4. 页面内用 canvas 拼接并逐块采样确认遮挡像素为纯黑，再校验 PNG 签名与尺寸；全部通过后才写入目标路径。
5. 如果浮层覆盖目标区域超过一半、截图期间布局变化或遮挡校验失败，直接取消且不写文件。

## 已知局限

- 本模块只覆盖 UI 操作，不判断频道成员、权限、连接、实际麦克风或对端收包。
- `join` 依赖专用 Vite 测试构建提供 `data-channel-id`；未注入该属性的页面无法进入指定频道。
- 截图默认不展示其他成员或对端成员的屏幕昵称与头像，双端身份关联需把两张单页截图与控制器事件日志合并判断。
- 本次只运行离线假 `page` 单测，没有在真实 ego-browser 中操作页面。

离线验证：

```powershell
node --test test/voice-e2e/ui.test.mjs
```
