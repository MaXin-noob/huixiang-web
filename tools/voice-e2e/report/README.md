# 双端语音测试报告模块

`index.mjs` 只负责证据归档、状态汇总、资源采样和离线复核。它不控制场景、不操作设备、不连接网络，也不分析音频内容。Node.js 22 ESM，无外部依赖。

## 接口

### `createReport(dir, metadata)`

`dir` 必须是主控预先创建的本轮独立绝对目录。`metadata` 至少包含非空 `runId`，可带 `scenario`、`host`、`port`、`commit`、`dirty` 等字段。

返回同步对象。

```js
const report = createReport(runDir, {
  runId,
  scenario: 'basic',
  host: 'ts6.xinmouren.cn',
  port: 9987,
  commit: 'abc1234',
  dirty: false,
})

report.event({ atMs: 1200, direction: 'A->B', action: 'mic-open' })
report.metric({ atMs: 1200, direction: 'A->B', latencyMs: 180 })
report.result({
  id: 'S08',
  status: 'pass',
  reason: 'A->B 收到“苹果一号”并完成渲染',
  evidence: ['events.jsonl', 'audio/B-from-A/S08.wav'],
})

const summary = report.finish()
```

- `event(data)` 同步追加一行 JSON 到 `events.jsonl`。
- `metric(data)` 同步写入 `metrics.csv`。列按首次出现顺序合并，新列出现时会原子重写已有行。
- `result({ id, status, reason, evidence })` 保存分项结论。`id` 匹配 `S01` 格式，`status` 只能是 `pass`、`fail`、`unverified`、`skipped`。同一 `id` 后写覆盖先写。
- `finish()` 再次校验全部证据，写入 `summary.json` 与 `report.md`，返回摘要对象。重复调用返回同一对象。结束后再写会抛错。

报告目录内已有 `events.jsonl`、`metrics.csv`、`summary.json` 或 `report.md` 时，`createReport` 拒绝启动，避免覆盖旧结果。

## 结论规则

- 任一分项为 `fail`，整体为 `fail`。
- 无失败但存在 `unverified`，整体为 `unverified`。
- 没有任何结果记录，或全部为 `skipped`，整体为 `unverified`。
- 至少一个 `pass` 且其余为 `pass` 或 `skipped`，整体为 `pass`。
- `pass` 必须提供证据。证据路径必须位于本轮目录内、为可读取的非空普通文件。缺失、为空、越界、不是普通文件或校验失败时，该项降为 `unverified`，原因中追加证据错误。
- `evidence` 中的路径相对本轮目录。摘要保存校验后的证据对象，包含规范化路径、字节数和 SHA-256。原始证据只读，不会被改写。

同步写盘使已经记录的事件和指标在异常中止时保留。主控应在 `try/finally` 中调用 `finish()`，让异常退出也留下可读的部分报告。

## 离线复核

`verifyReport(dir)` 同步读取 `summary.json`，重新检查所有证据文件和 SHA-256，返回校验后对象。它不写入或修改 `summary.json`、`report.md` 或原始证据。

```js
import { verifyReport } from './tools/voice-e2e/report/index.mjs'

const checked = verifyReport(runDir)
// checked.integrityOk 表示清单和证据文件完整性
// checked.status 表示按现有证据重新推导后的测试结论
```

证据丢失或被替换时，`integrityOk` 为 `false`，原先依赖该证据的 `pass` 会重算为 `unverified`。`verifyReport` 不执行音频分析，只验证目录、文件和哈希。

## 资源采样

`monitor(dir)` 是异步函数，默认等待约 100 ms 取得当前 Node 进程 CPU 增量，同时读取运行证据目录所在磁盘卷和进程内存。

```js
const sample = await monitor(runDir)
report.metric(sample)
```

主要字段包括 `freeBytes`、`totalBytes`、`processCpuPercent`、`processCpuUserMicros`、`processCpuSystemMicros`、`cpuCount`、`rssBytes`、`heapUsedBytes`、`systemFreeBytes`、`systemTotalBytes` 和 `measuredAt`。`freeBytes` 是当前进程可用的磁盘空间，`processCpuPercent` 以单个逻辑核为 100%，不等于整机 CPU 占用。

归因局限如下。

- CPU 和进程内存只代表当前 Node 控制器进程，不包含浏览器渲染进程、WebView2、音频工作线程或其他应用。
- 不能把该采样结果解释为浏览器进程汇总，更不能归因到单个测试标签页。
- `systemFreeBytes` 与 `systemTotalBytes` 是主机内存快照，不表示某一端或某场景独占的内存。
- 磁盘指标只反映运行证据所在卷，不覆盖其他盘符或服务端资源。

## 隐私脱敏

事件、指标、原因和元数据在写入前递归脱敏。敏感键名包括口令、令牌、密钥、授权头、Cookie、设备标识和身份信息。自由文本中的 `Bearer`/`Basic` 凭据、JWT、常见 `sk-` 密钥、查询参数中的口令或令牌、URL 用户信息以及用户目录名会被替换。

键名匹配和正则脱敏不能识别任意格式的私密内容。主控仍应只提交本轮测试用户和获准样本的记录，不传入账号令牌、完整设备 ID、服务器口令、无关成员信息或原始网络载荷。

## 离线测试

```powershell
node --test test/voice-e2e/report.test.mjs
```

测试只使用临时目录和自造文件，不启动浏览器、设备、实际语音场景或网络请求。
