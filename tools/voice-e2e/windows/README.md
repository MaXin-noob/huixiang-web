# Windows 虚拟音频端点与样本

本目录只实现 T02 所需的本机能力：枚举 WinMM `waveOut` 端点、为 A/B 两路选择指定的 Voicemeeter 虚拟播放端点、按端点播放 48 kHz PCM16 单声道 WAV，以及可选地调用 Windows 本地 SAPI 准备样本。

## 端点选择

`index.mjs` 不读取默认播放设备，也不会选择实体声卡。WinMM 枚举结果只按以下名称前缀映射：

| 角色 | 允许的端点名称前缀 | 目标线路 |
| --- | --- | --- |
| A | `Voicemeeter Input` 或 `Voicemeeter VAIO Input` | Voicemeeter Input |
| B | `Voicemeeter Aux Input` 或 `Voicemeeter Aux VAIO Input` | Voicemeeter AUX Input |

名称匹配严格从开头开始，允许 WinMM 常见的 `(VB-Audio ...)` 后缀。缺少任一路、匹配到多个端点，或两路落到同一端点时直接失败，不回退到默认设备或实体设备。端点名称被重命名、驱动未安装时同样失败，需先完成 T01 的接线检查。

## API

```js
import { inspectDevices, playWav } from './index.mjs';

const inspected = await inspectDevices();
// ok 为 true 时：
// {
//   ok: true,
//   devices: [{ id, name, channels }],
//   endpoints: { A: { id, name, channels }, B: { id, name, channels } }
// }
// 失败时 ok 为 false，并带 reason；devices、endpoints 仍返回可供排查。

const controller = new AbortController();
const timing = await playWav('A', 'E:\\absolute\\A1.wav', {
  signal: controller.signal,
  onStart(startedAt) {
    // waveOutWrite 已成功受理播放缓冲，可在此执行开麦确认后的中途操作。
  },
});
// timing: { startedAt: number, endedAt: number }
```

`inspectDevices()` 仅调用 WinMM `waveOutGetNumDevs` 和 `waveOutGetDevCapsW` 枚举播放端点，不申请麦克风、不修改系统默认设备、不调整音量。

`playWav(role, file, { signal, onStart } = {})` 的约束如下：

- `role` 只接受 `A` 或 `B`，`file` 必须是绝对路径。
- 输入必须是单声道、48 kHz、16 位 PCM WAV；播放前在 Node 与 WinMM 辅助进程中各校验一次。
- 每次播放前重新枚举端点，并用显式 `waveOut` 设备 ID 打开；打开前在 Node 与 WinMM 辅助进程中均核对白名单设备名称，不使用 `WAVE_MAPPER`。
- 播放缓冲完全写入后等待 `WHDR_DONE` 才返回，因而等待整段播完。A、B 两路可分别启动并并发播放。
- `WinMM` 辅助进程在 `waveOutWrite` 成功时立即向标准输出写入单行启动标记并刷新，Node 收到后同步调用 `onStart(startedAt)`。该回调发生在播放尚未结束时，可用于开麦后的中途操作。`onStart` 仅接收一次启动事件，其同步异常会终止子进程并拒绝本次播放；不会等待 Promise 返回值。
- `signal` 中止时终止辅助进程并拒绝为 `AbortError`；Windows 随进程关闭释放播放句柄，不返回正常结束时间。
- 脚本自带超时。超时或异常时停止并关闭 `waveOut` 句柄，然后拒绝 Promise。
- .NET 8 SDK 首次调用时构建 VoiceHost.exe；直接运行编译后的工具，仍遵守系统权限，不更改执行策略。

### 时间边界

`startedAt` 是 `waveOutWrite` 调用前一刻的本地系统墙钟毫秒数，与 `Date.now()` 同一量纲。`endedAt` 是轮询观察到 `WHDR_DONE` 后的时刻，轮询间隔约 5 ms。驱动真正开始出声可能略晚于 `startedAt`，硬件尾部排空也可能略晚于 `endedAt`，因此两端都是估计边界，且系统对时跳变会影响差值。它们不包含 .NET 辅助进程启动时间。

## 样本准备（可选）

辅助工具不自动生成语音，也不把样本写入仓库。需要时经用户授权执行：

```powershell
node tools/voice-e2e/windows/prepare-samples.mjs --output E:\path\to\voice-samples
```

命令只调用 Windows 已安装的本地中文 SAPI 语音，固定输出单声道 48 kHz PCM16 WAV。未安装中文语音时直接失败，不下载、不安装任何组件，也不访问网络。目录内任一同名文件已存在时，命令在合成前失败；发布阶段使用独占创建，绝不覆盖旧文件。

生成文件名固定如下，用户也可以完全自备同格式文件：

| 用例 | 文件 | 内容 |
| --- | --- | --- |
| F01 | `A1.wav` 单播，或 `A1.wav` + `B1.wav` 并发 | 单路校准与两路隔离；数字静音来自不启动播放器时的静音基线 |
| F02 | `A1.wav`、`A2.wav`、`A3.wav` | 甲声依次说“苹果一号”“苹果二号”“苹果三号” |
| F03 | `B1.wav`、`B2.wav`、`B3.wav` | 乙声依次说“橙子四号”“橙子五号”“橙子六号” |
| F04 | `clean.wav`、`soft.wav`、`loud.wav` | 同一连续数字短句的正常、轻声、较大音量版本，首尾字清楚且不削波 |
| F05 | `fan.wav`、`keys.wav`、`fan-mix.wav`、`keys-mix.wav` | 确定性近似的风扇声、键盘瞬态声，以及固定比例人声混合 |

所有生成短句限制在 1～5 秒。仅有一个本地中文语音时，B 路通过确定性重采样改变音高与时长来区分音色；有两个中文语音时使用第二个语音。噪声由固定随机种子生成，便于复现，但不是实录噪声。

## 限制与安全边界

- 只支持 Windows 和 .NET 8 SDK，使用 WinMM P/Invoke 与本地 SAPI COM；不依赖第三方 Node 或 NuGet 包。
- C# 源码位于 `host/`，使用 UTF-8 JSON 传入、UTF-8 标准输出返回；bin/obj 为本机编译产物。
- 只按 Voicemeeter 播放端点名称识别线路。不验证 Voicemeeter 内部的 B1/B2 路由、增益、采样率或静音状态，这部分仍需在线路核验中检查。
- WinMM 设备名最长 31 个字符，因此匹配以稳定的名称前缀为准。
- 同一角色不要并发启动多个 WAV；本模块支持的是 A、B 双路并发，不负责同一端点上的排队或混音。
- `playWav` 不改变音量、默认设备或混音器配置，也不读取麦克风。实体声卡、桌面声音及其他应用是否混入，必须由独立隔离检查确认。
- 采样率固定为 48 kHz。Voicemeeter 或 Windows 是否在驱动层重采样，需要在真机验收时记录，不能由本模块推断。

本地 SAPI 合成遇到错误（例如 0x80045040）时保留错误并停止合成；可使用已批准的本地 WAV 样本继续线路校准，不修改 Windows 注册表、语音配置或脚本执行策略。非语音校准信号不能代替中文句子验收。
