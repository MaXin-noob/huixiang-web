# RNNoise 降噪：构建、对照与复现

本目录保存 RNNoise 接入所需的锁定源码、适配层、构建脚本与原生对照程序。
运行时资源在 `src/audio/rnnoise/`，自动化测试在 `test/rnnoise-*.mjs`。
所有元数据以 [manifest.json](manifest.json) 为准，`src/audio/rnnoise/manifest.ts`
是它在 TypeScript 侧的镜像（测试会核对两份一致）。

## 锁定信息

| 项目 | 值 |
| --- | --- |
| 上游仓库 | https://github.com/xiph/rnnoise |
| 上游提交 | `70f1d256acd4b34a572f999a05c87bf00b67730d` |
| 上游许可 | BSD-3-Clause（`upstream/COPYING`） |
| 模型版本（`upstream/model_version`） | `0a8755f8e2d834eff6a54714ecc7d75f9932e845df35f8b59bc52a7cfe6e8b37` |
| 模型下载地址 | https://media.xiph.org/rnnoise/models/rnnoise_data-<模型版本>.tar.gz |
| 模型压缩包 SHA-256 | 同上（由构建脚本强校验） |
| 模型文件 | 默认完整模型 `src/rnnoise_data.c`（未使用 `little` 模型） |
| `rnnoise_data.c` SHA-256 | `d6021b7697677c4d2274c912975e143765552b0e6f25500aa660fdb4a9849be5` |
| `rnnoise_data.h` SHA-256 | `09ff880bddd0fc74a2ae0e5ec6c8d65714031b08d0c3f672493acd9e189c5855` |
| 工具链 | `zig 0.14.0-dev.2456+a68119f8f` |
| 目标 | `wasm32-wasi`，WASI reactor，单线程，无 SIMD |
| 产物 | `src/audio/rnnoise/rnnoise.wasm` |
| WASM 大小 | `14,801,219` 字节 |
| WASM SHA-256 | `cb6bf38b28e522c6ac930d44ca01706d1d3805105764ff4e4a6eefa37395f4f9` |
| 初始内存 / 栈 | `15,073,280` 字节（230 页）/ `262,144` 字节 |
| 接口版本 | `hx_abi_version() = 1`，`hx_frame_size() = 480` |

## 为什么不是 Emscripten

开发书第 3.2 节建议以固定 Emscripten SDK 验证最小构建，但也允许按实测调整。
本次环境无法获取 Emscripten SDK，改用版本同样固定的 Zig（npm 包
`@ryoppippi/zig-win32-x64@0.14.0-dev.2456+a68119f8f`）。Zig 自带 clang 前端与
wasi-libc，可直接产出无 JS 胶水、无内存增长的 WASI reactor。产物差异记录如下：

- 导入只有 4 个真实用到的 WASI 函数（见 `manifest.json.imports`），均已在
  `src/audio/rnnoise/probe.ts` 与 `rnnoise-worklet.js` 中实现并测试；
  `fd_prestat_get` / `fd_prestat_dir_name` 返回 `EBADF`，`random_get` 实际写内存且
  越界返回 `EFAULT`，`proc_exit` 直接报错，没有任何空函数吞掉未知导入。
- 入口为 WASI reactor 的 `_initialize()`，主线程探测与 Worklet 均在创建句柄前
  调用一次；不依赖 Emscripten 运行时的 `__wasm_call_ctors`。
- 主线程 `probe.ts` 使用异步 `WebAssembly.instantiate`：初始内存约 14.4 MB，Chrome
  禁止主线程同步 `new WebAssembly.Instance` 实例化超过 8 MB 内存的模块（真实浏览器
  验收时发现并修正）。
- 未启用内存增长（固定 230 页），未使用 SIMD / 多线程 / SharedArrayBuffer。

## 编译参数与源文件顺序

完整参数写进 `manifest.json.buildFlags`，由 [build.mjs](build.mjs) 执行：

```
zig cc -target wasm32-wasi -mexec-model=reactor -O3 \
  -I tools/rnnoise/upstream/include -I tools/rnnoise/upstream/src -I <model>/src \
  -Wl,--no-entry -Wl,--export-memory -Wl,-z,stack-size=262144 -Wl,--strip-all \
  -o <out> \
  tools/rnnoise/hx_rnnoise.c \
  tools/rnnoise/upstream/src/{denoise,rnn,pitch,kiss_fft,celt_lpc,nnet,nnet_default,parse_lpcnet_weights}.c \
  <model>/src/rnnoise_data.c \
  tools/rnnoise/upstream/src/rnnoise_tables.c
```

`parse_lpcnet_weights.c`、`rnnoise_data.c`、`rnnoise_tables.c` 的顺序会影响最终
二进制摘要，脚本固定为上述顺序。原生对照（`native_ref.c`）使用同一份上游源码、
模型与相同的源文件顺序，仅去掉 WASM 目标参数和链接选项。

## 复现步骤

需要 Node.js 22、pnpm 10、`tar`，以及固定版本的 Zig 和模型压缩包：

```powershell
Set-Location E:\huixiang\前端
node tools/rnnoise/build.mjs `
  --zig <zig.exe 路径> `
  --model-tar <rnnoise_data-0a8755f8….tar.gz> `
  --out <输出 wasm 路径> `
  --build-dir <临时构建目录>
```

脚本会依次：

1. 校验 Zig 版本与 `manifest.json.toolchain` 完全一致；
2. 校验 `upstream/model_version`、模型压缩包/`rnnoise_data.c`/`rnnoise_data.h` 摘要；
3. 编译并运行原生对照程序，生成 <build-dir>/native.f32；
4. 编译 WASM，校验大小、SHA-256、导入导出列表；
5. 用真实 WASM 运行 W01/W02，按清单阈值判定，失败即非零退出。

日常 `pnpm run build` 不联网下载模型，也不重新编译 WASM：`rnnoise.wasm` 作为受控
二进制资产随仓库版本管理；`test/rnnoise-wasm.mjs` 与 `test/rnnoise-assets.mjs`
会在 CI 中核对它与清单一致。

## 验证数据

输入样本由 [sample.mjs](sample.mjs) 生成（2 秒、48 kHz、96,000 点，确定性合成语音
与分段噪声，不使用任何真实录音），SHA-256
`a93e8f83676d2a85c8beb7956e512fe5a8beb5abd828f08d9f676bfe88805582`。原生参考
输出保存为 `test/fixtures/rnnoise-native-ref.f32`，SHA-256
`c4592c3b917df722cd83e8ffebe89d82feaf6e80b3c369d36fb80afae34e3719`。
两边使用相同的 480 点适配器、`*32768` / `/32768` 与限幅规则。

W01（真实 WASM vs 原生，200 帧）：

| 指标 | 实测 | 阈值 |
| --- | --- | --- |
| `maxAbsDiff` | `0.00012223795056343079` | `<= 0.001` |
| `rmse` | `0.00000543237568950819` | `<= 0.00005` |
| `rmsRatio` | `0.9999921390362497` | `[0.999, 1.001]` |
| 分段 RMS 最大差 | 约 `7.58e-7` | `<= 0.0001` |
| `peakWasm` / `peakNative` | `0.25579550862312317` / `0.25579822063446045` | 差异 `< 1e-4` |

W02：实例先处理 20 帧高能信号，再 `hx_reset()` 后处理样本 B；与全新实例直接处理 B
逐点差异为 `0`（阈值 `<= 0.000001`）。两个实例交替处理不同输入时结果也各自与单独
运行一致。

W03：无效句柄调用返回错误；未知导入名被 `probe.ts` 拒绝；`random_get` 越界返回
`EFAULT` 且不写内存。

## 重复构建

同一工具链、同一源文件顺序两次独立构建（不同临时输出名，`-Wl,--strip-all`）的
WASM SHA-256 完全一致，`name` 自定义段已移除。若更换 Zig 版本或源文件顺序，摘要
会变化，需要同步更新 `manifest.json` 与 `manifest.ts`。

## 许可与权重说明

- RNNoise 源码为 BSD-3-Clause，文本见 `upstream/COPYING`。
- 模型权重由 RNNoise 上游项目通过 media.xiph.org 发布，压缩包内只有
  `src/rnnoise_data*.c/h` 与 `models/*.pth`，**没有单独的权重许可文件**；上游
  `README` 说明模型仅使用公开数据集训练。当前按 RNNoise 项目整体 BSD-3-Clause
  记录，但这属于待法务确认项。
- WASM 产物还链接了 Zig `compiler_rt`（MIT）、wasi-libc（Apache-2.0 with LLVM
  exceptions / Apache-2.0 / MIT 多许可，本次按 MIT 条款分发）及其派生的 musl
  部分（MIT）。
- 汇总声明随前端静态资源发布：`public/third-party-notices.txt`；详细整理见
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

**发布前提醒**：开发书第 3.2 节要求「模型权重来源或再分发条件无法核实时，保留
实验结果，暂停发布该产物」。权重压缩包未附带独立许可文本，本仓库仅完成代码与
构建接入，正式生产发布前需由项目负责人确认该项风险。
