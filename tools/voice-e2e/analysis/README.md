# 离线音频分析模块

仅依赖 Node.js 22 内置模块，ESM，无第三方依赖。所有文件读写与分析均为同步调用，不访问设备、网络或浏览器。

## 导出接口

```js
import {
  SAMPLE_RATE,
  readWav,
  writeWav,
  compareAudio,
  compareQuality,
} from './index.mjs';
```

### `readWav(file)`

- `file` 必须是绝对路径。
- 只接受 48 kHz、单声道、16 位 PCM WAV。
- 返回 `Float32Array`，采样范围为 `[-1, 1)`，按 `int16 / 32768` 转换。
- 损坏、缺块、非目标格式均抛出异常。

### `writeWav(file, samples)`

- `file` 必须是绝对路径，必要时创建父目录。
- `samples` 必须是 `Float32Array`。
- 写入 48 kHz、单声道、16 位 PCM WAV；超出范围会饱和到 `[-32768, 32767]`，NaN/Infinity 写为 0。

### `compareAudio(reference, received)`

输入均为 48 kHz 单声道 `Float32Array`。返回可直接 `JSON.stringify` 的对象：

```js
{
  matched: boolean,
  score: number,                 // 0..1，时域包络、频谱特征与覆盖率的综合置信度
  offsetMs: number | null,       // 接收音频相对参考音频的起点偏移；未匹配为 null
  gaps: [{ startMs, endMs }],    // 接收音频时间线上的异常缺口
  rmsDb: number | null,          // 接收音频整体 RMS（dBFS）；数字静音为 null
  clipped: number,               // 接收音频 |x| >= 0.999 的采样数
  referenceRmsDb,
  referenceClipped,
  peakDb,
  durationMs,
  referenceDurationMs,
  correlation,                   // 5 ms 包络归一化相关系数
  spectralSimilarity,            // 对齐有声帧的四频带能量分布相似度
  onsetCorrelation,              // 正包络起始沿的归一化相关（0..1）
  temporalConsistency,           // 300 ms 分窗中通过包络、起始沿与频谱校验的能量占比
  coverage,                      // 对参考有效能量的时间覆盖率
  ambiguous: boolean,
  duplicates: [{ offsetMs, score }],
  missingHeadMs,
  missingTailMs,
  truncatedHead,
  truncatedTail,
  quality: { ... },              // 与 compareQuality 相同的字段
  reason: string | null,
}
```

约定：

- `offsetMs > 0` 表示接收信号整体晚于参考出现。`offsetMs < 0` 表示参考开头未进入接收文件。
- `gaps` 坐标属于接收音频时间线。仅当缺口落在参考音频的有效语音区间内才报告；参考自身的自然停顿不会报告。
- `duplicates` 是与首选位置相隔足够远的其他完整匹配。检测到时仍保留 `matched` 和首个 `offsetMs`，并置 `ambiguous: true`，由上层判定歧义。
- 数字静音或过低电平会被拒绝，`reason` 分别为 `reference_silence` / `received_silence`。错源、内容不一致返回 `offsetMs: null` 与 `reason: "source_mismatch"`。
- 首尾缺失仍可在剩余内容充分匹配时返回 `matched: true`，由 `missingHeadMs` / `missingTailMs` 和 `truncated*` 标记。`clipped` 是幅度削波采样数，不是首尾吞字。

### `compareQuality(reference, received, offsetMs = 0)`

比较同一时间段的原始与处理后音频。`offsetMs` 应使用 `compareAudio` 的匹配结果；省略或传 `null` 时按 0 对齐。返回：

- `referenceRmsDb`、`receivedRmsDb`、`loudnessChangeDb = received - reference`。
- `referencePeakDb`、`receivedPeakDb`、`peakChangeDb`。
- `referenceClipped`、`receivedClipped`、`clippedFraction`。
- `referenceNoiseFloorDb`、`receivedNoiseFloorDb`、`noiseAttenuationDb = referenceFloor - receivedFloor`，正值表示低能量本底下降。
- `referenceSpeechLevelDb`、`receivedSpeechLevelDb`、`speechLevelChangeDb`。
- `referenceSnrProxyDb`、`receivedSnrProxyDb`、`snrProxyChangeDb`。
- `noiseFloorZeroed`：参考有可测本底，而处理后本底降至数字零。
- `alignedMs`：实际参与比较的时长。

本底取对齐片段 5 ms 帧 RMS 的第 15 百分位，语音电平取第 85 百分位。它们是无语音活动检测的统计代理，不等于在纯噪声区间单独计算的噪声衰减。项目参考目标仍是稳态噪声衰减中位数至少 6 dB、干净语音响度变化不超过 3 dB，但模块不自动把退化改写成通过。

## 匹配与检测阈值

以下常量位于 `index.mjs`：

| 项目 | 阈值 / 参数 | 说明 |
| --- | --- | --- |
| 采样率 | 48,000 Hz | 仅支持 48 kHz 单声道 16 位 PCM WAV |
| 帧步进 / 粗窗 | 5 ms / 10 ms | 包络对齐与缺口定位；细对齐 1 ms 步进 |
| 静音判定 | RMS < 0.0008 或峰值 < 0.002 | 任一输入满足即拒绝匹配 |
| 最短证据 | 参考 40 ms，接收 20 ms | 更短返回 `too_short` |
| 有效重叠 | 至少较短输入帧数的 25% | 过短重叠不参与候选对齐 |
| 匹配条件 | `correlation >= 0.58`、`coverage >= 0.40`、`spectralSimilarity >= 0.46`、`onsetCorrelation >= 0.45`、`temporalConsistency >= 0.80`、`score >= 0.33` | 全部同时满足 |
| `score` | `correlation × spectralSimilarity × (0.7 + 0.3 × coverage)` | 截断到 0..1 |
| 分窗一致性 | 300 ms 窗 / 150 ms 步进；局部包络相关 >= 0.50、起始沿相关 >= 0.30、四频带分布重叠 >= 0.68 | 统计有内容窗口的参考能量通过比例 |
| 尾段一致性 | 最后一个完整接收且能量 >= 参考总能量 1% 的窗口必须通过；起始沿弱时要求频谱分布重叠 >= 0.82 | 尾段已判定截断时改用 `missingTailMs` 报告 |
| 缺口最短长度 | 70 ms | 100 ms 缺口经 10 ms 窗平滑后仍稳定检出 |
| 首尾缺失标记 | 40 ms | 小于该值视为边界抖动 |
| 幅度削波 | `|sample| >= 0.999` | 计采样个数 |
| 重复/歧义 | 备选完整匹配覆盖率 >= 0.65、相关系数 >= max(0.68, 主相关 × 0.88) | 与首选位置至少相隔 150–400 ms |

匹配采用基线扣除后的平方根 RMS 包络做归一化互相关，优先以参考有效开头定位，避免缺口后移位把首选偏移拉到后半段；再用 1 ms 步进细对齐。随后以四频带能量分布、正包络起始沿和 300 ms 分窗一致性校验内容，并专项检查完整收到的尾段，降低相似开头不同结尾、或节奏偶然接近的错源误匹配。缺口通过检测接收音频的低能量连续段并映射回参考有效区间确认；验证一致性时会比较原偏移与缺口长度平移后的后缀，兼容“静音替换”和“插入静音”两种 100 ms 缺口。

## 算法局限

- 这是声学内容对齐器，不做语音识别、说话人识别或文字判定。两个内容不同但包络和频谱都高度一致的信号无法可靠区分。
- 极端低信噪比、强混响、动态压缩/降噪显著改变包络或频谱时，相似度会下降并可能转为未匹配；应保存原始证据供复听。
- 仅支持恒定全局偏移。长录音中若存在漂移、分段跳变、替换与插入混合的多重缺口，整体 `offsetMs` 不能表达分段时钟漂移；单次替换或插入缺口可参与一致性复核。
- 缺口依赖低能量段相对本底可辨。缺口内底噪与语音电平接近，或降噪器把弱语音与底噪一并压平时，可能漏报或把弱音节标成缺口。
- 首尾缺失按有效帧边界估算，精度受 5–10 ms 分析窗影响；它不能判断缺失的是哪个字。
- 百分比本底/语音电平会在连续无停顿语音上失真，不能替代指定纯噪区间的降噪计算。
- 离线单测只使用纯内存合成的非音乐噪声波形和降噪/量化近似，不包含真实语音、真实 Opus 编解码、WebView2 或双端链路；这些仍须由主流程的端到端测试验证。
