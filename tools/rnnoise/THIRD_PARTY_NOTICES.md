# RNNoise 产物第三方声明

`src/audio/rnnoise/rnnoise.wasm`（版本 `rnnoise-70f1d25-0a8755f8-abi1`，SHA-256
`cb6bf38b28e522c6ac930d44ca01706d1d3805105764ff4e4a6eefa37395f4f9`）包含以下
第三方作品。完整许可文本随前端静态资源发布在
[`public/third-party-notices.txt`](../../public/third-party-notices.txt)，开发时也会在
构建后复制到 `dist/third-party-notices.txt`。

| 作品 | 用途 | 许可 | 文本位置 |
| --- | --- | --- | --- |
| Xiph RNNoise（提交 `70f1d256acd4b34a572f999a05c87bf00b67730d`） | 降噪算法与默认模型数据 | BSD-3-Clause | `tools/rnnoise/upstream/COPYING` |
| Zig `compiler_rt` | WASM 运行时支持 | MIT | `public/third-party-notices.txt` |
| wasi-libc | WASI 系统调用与 libc 底层 | Apache-2.0 with LLVM exceptions / Apache-2.0 / MIT（多许可，本次按 MIT 分发） | `public/third-party-notices.txt` |
| musl（wasi-libc 派生部分） | libc 上层实现 | MIT | `public/third-party-notices.txt` |

## 模型权重

- 版本：`0a8755f8e2d834eff6a54714ecc7d75f9932e845df35f8b59bc52a7cfe6e8b37`
- 来源：`https://media.xiph.org/rnnoise/models/rnnoise_data-<版本>.tar.gz`
- 压缩包内文件：`src/rnnoise_data.c`、`src/rnnoise_data.h`、
  `src/rnnoise_data_little.c`、`src/rnnoise_data_little.h`、
  `models/rnnoise10Ga_12.pth`、`models/rnnoise10Gb_15.pth`。
- **未发现单独的权重许可文件**。上游 `README` 说明模型仅使用公开数据集训练；
  RNNoise 项目整体以 BSD-3-Clause 发布，目前按项目许可记录。
- 2026-12-31 项目负责人确认本版本权重按项目许可随本次版本分发并授权发布。
  此确认限于上述版本。上游压缩包没有独立权重许可文本，升级模型时需重新核对。
