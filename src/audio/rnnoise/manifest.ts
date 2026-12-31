// 锁定清单：与 tools/rnnoise/manifest.json、构建脚本和 test/rnnoise-assets.mjs 保持一致。
// 这里不导入 .wasm，确保 node:test 可以直接读取。

export const RNNOISE_MANIFEST = {
  version: 'rnnoise-70f1d25-0a8755f8-abi1',
  abiVersion: 1,
  frameSize: 480,
  upstreamRepo: 'https://github.com/xiph/rnnoise',
  upstreamCommit: '70f1d256acd4b34a572f999a05c87bf00b67730d',
  modelVersion: '0a8755f8e2d834eff6a54714ecc7d75f9932e845df35f8b59bc52a7cfe6e8b37',
  toolchain: 'zig 0.14.0-dev.2456+a68119f8f',
  wasmFile: 'rnnoise.wasm',
  wasmSha256: 'cb6bf38b28e522c6ac930d44ca01706d1d3805105764ff4e4a6eefa37395f4f9',
  wasmSize: 14801219,
  imports: [
    'wasi_snapshot_preview1.fd_prestat_dir_name',
    'wasi_snapshot_preview1.fd_prestat_get',
    'wasi_snapshot_preview1.proc_exit',
    'wasi_snapshot_preview1.random_get',
  ] as string[],
  exports: [
    'memory',
    '_initialize',
    'hx_abi_version',
    'hx_frame_size',
    'hx_create',
    'hx_destroy',
    'hx_input_ptr',
    'hx_output_ptr',
    'hx_process',
    'hx_reset',
  ] as string[],
  w01: {
    sampleSha256: 'a93e8f83676d2a85c8beb7956e512fe5a8beb5abd828f08d9f676bfe88805582',
    nativeFixtureSha256: 'c4592c3b917df722cd83e8ffebe89d82feaf6e80b3c369d36fb80afae34e3719',
    frames: 200,
    maxAbsDiff: 0.00012223795056343079,
    rmse: 0.00000543237568950819,
    rmsWasm: 0.04364529334767974,
    rmsNative: 0.04364563644444569,
    rmsRatio: 0.9999921390362497,
    peakWasm: 0.25579550862312317,
    peakNative: 0.25579822063446045,
    thresholds: {
      maxAbsDiff: 0.001,
      rmse: 0.00005,
      rmsRatioMin: 0.999,
      rmsRatioMax: 1.001,
      segmentRmsMaxDiff: 0.0001,
    },
  },
  w02: {
    maxAbsDiff: 0,
    threshold: 0.000001,
  },
} as const;

export type RnnoiseManifest = typeof RNNOISE_MANIFEST;

