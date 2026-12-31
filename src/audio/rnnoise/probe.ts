// 主线程侧对编译好的 RNNoise WASM 做结构与自检校验。
// 与 rnnoise-worklet.js 的导入实现保持一致；清单里的导入列表变化时这里必须同步。

import { RNNOISE_MANIFEST } from './manifest.ts';
import { MicError, micError } from '../mic-processing.ts';

export const RNNOISE_REQUIRED_EXPORTS = [
  '_initialize',
  'hx_abi_version',
  'hx_frame_size',
  'hx_create',
  'hx_destroy',
  'hx_input_ptr',
  'hx_output_ptr',
  'hx_process',
  'hx_reset',
] as const;

export const HX_FRAME_SIZE = 480;

const WASI_EBADF = 8;
const WASI_EFAULT = 21;

export interface WasmMemoryHolder {
  memory: WebAssembly.Memory | null;
}

let fallbackSeed = 0x9e3779b9;

function fillRandomBytes(view: Uint8Array): void {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(view);
    return;
  }
  let x = fallbackSeed >>> 0;
  for (let i = 0; i < view.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    fallbackSeed = x >>> 0;
    view[i] = fallbackSeed & 0xff;
  }
}

/**
 * 只实现构建清单中实际出现、且已验证过的 WASI 导入；未知导入直接拒绝。
 * 产物是 WASI reactor：_initialize 时 libc 只调用一次 random_get（4 字节栈守卫）。
 */
export function createRnnoiseImports(
  importNames: readonly string[],
  holder: WasmMemoryHolder = { memory: null },
): WebAssembly.Imports {
  const preview1: Record<string, (...args: number[]) => number | void> = {
    proc_exit: (code: number) => {
      throw new Error(`rnnoise wasm exited with ${code}`);
    },
    fd_prestat_get: () => WASI_EBADF,
    fd_prestat_dir_name: () => WASI_EBADF,
    random_get: (ptr: number, len: number) => {
      const mem = holder.memory;
      if (!mem || ptr < 0 || len < 0 || ptr + len > mem.buffer.byteLength) return WASI_EFAULT;
      try {
        fillRandomBytes(new Uint8Array(mem.buffer, ptr, len));
        return 0;
      } catch {
        return WASI_EFAULT;
      }
    },
  };
  const imports: Record<string, Record<string, (...args: number[]) => number | void>> = {
    wasi_snapshot_preview1: {},
  };
  for (const full of importNames) {
    const dot = full.indexOf('.');
    const mod = dot >= 0 ? full.slice(0, dot) : 'wasi_snapshot_preview1';
    const name = dot >= 0 ? full.slice(dot + 1) : full;
    if (mod !== 'wasi_snapshot_preview1' || !(name in preview1)) {
      throw micError('abi-mismatch', `unsupported wasm import ${full}`);
    }
    imports[mod][name] = preview1[name];
  }
  return imports;
}

export interface RnnoiseProbeResult {
  abiVersion: number;
  frameSize: number;
  imports: string[];
  exports: string[];
}

/**
 * 校验 WASM 的导入导出、ABI 版本、帧长、内存区间与对齐，并执行一帧静音自检。
 * 任一条件不满足都抛出对应错误码；不运行不匹配的组合。
 *
 * 必须异步实例化：产物初始内存约 14.4 MB，主线程同步 `new WebAssembly.Instance`
 * 对超过 8 MB 内存的模块会被浏览器拒绝（WebAssembly.instantiate 不受此限）。
 */
export async function probeRnnoiseModule(module: WebAssembly.Module): Promise<RnnoiseProbeResult> {
  const imports = WebAssembly.Module.imports(module);
  const importNames = imports.map((entry) => `${entry.module}.${entry.name}`).sort();
  const expectedImports = [...RNNOISE_MANIFEST.imports].sort();
  if (importNames.length !== expectedImports.length ||
      importNames.some((name, i) => name !== expectedImports[i])) {
    throw micError('abi-mismatch', 'wasm import list mismatch');
  }
  const exports = WebAssembly.Module.exports(module);
  const exportNames = exports.map((entry) => entry.name);
  const expectedExports = [...RNNOISE_MANIFEST.exports].sort();
  const sortedExportNames = [...exportNames].sort();
  if (
    sortedExportNames.length !== expectedExports.length ||
    sortedExportNames.some((name, i) => name !== expectedExports[i])
  ) {
    throw micError('abi-mismatch', 'wasm export list mismatch');
  }
  for (const required of RNNOISE_REQUIRED_EXPORTS) {
    if (!exportNames.includes(required)) {
      throw micError('abi-mismatch', `missing export ${required}`);
    }
  }
  if (!exports.some((entry) => entry.kind === 'memory')) {
    throw micError('abi-mismatch', 'missing memory export');
  }
  const holder: WasmMemoryHolder = { memory: null };
  try {
    const instance = await WebAssembly.instantiate(
      module,
      createRnnoiseImports(importNames, holder),
    );
    const ex = instance.exports as Record<string, unknown>;
    const memory = Object.values(ex).find((v): v is WebAssembly.Memory => v instanceof WebAssembly.Memory);
    if (!memory) throw micError('abi-mismatch', 'missing memory');
    holder.memory = memory;
    return runSelfTest(ex, memory, importNames, exportNames);
  } catch (e) {
    if (e instanceof MicError) throw e;
    throw micError('wasm-invalid', e instanceof Error ? e.message : String(e));
  }
}

function runSelfTest(
  ex: Record<string, unknown>,
  memory: WebAssembly.Memory,
  importNames: string[],
  exportNames: string[],
): RnnoiseProbeResult {
  try {
    const init = ex._initialize;
    if (typeof init !== 'function') throw micError('abi-mismatch', 'missing _initialize');
    init();
  } catch (e) {
    if (e instanceof MicError) throw e;
    throw micError('wasm-invalid', e instanceof Error ? e.message : String(e));
  }
  let abiVersion: number;
  let frameSize: number;
  try {
    abiVersion = (ex.hx_abi_version as () => number)();
    frameSize = (ex.hx_frame_size as () => number)();
    if (abiVersion !== RNNOISE_MANIFEST.abiVersion || frameSize !== RNNOISE_MANIFEST.frameSize) {
      throw micError('abi-mismatch', `abi ${abiVersion} frame ${frameSize}`);
    }
    const create = ex.hx_create as () => number;
    const destroy = ex.hx_destroy as (h: number) => void;
    const inputPtr = ex.hx_input_ptr as (h: number) => number;
    const outputPtr = ex.hx_output_ptr as (h: number) => number;
    const process = ex.hx_process as (h: number) => number;
    const reset = ex.hx_reset as (h: number) => number;
    const handle = create();
    if (!handle) throw micError('wasm-invalid', 'hx_create failed');
    try {
      const ip = inputPtr(handle);
      const op = outputPtr(handle);
      if (!ip || !op || (ip & 3) !== 0 || (op & 3) !== 0) {
        throw micError('wasm-invalid', 'invalid buffer pointers');
      }
      if (ip + HX_FRAME_SIZE * 4 > memory.buffer.byteLength ||
          op + HX_FRAME_SIZE * 4 > memory.buffer.byteLength) {
        throw micError('wasm-invalid', 'buffer out of range');
      }
      const input = new Float32Array(memory.buffer, ip, HX_FRAME_SIZE);
      const output = new Float32Array(memory.buffer, op, HX_FRAME_SIZE);
      input.fill(0);
      output.fill(0);
      const prob = process(handle);
      if (!Number.isFinite(prob) || prob < 0) throw micError('wasm-invalid', 'self-test failed');
      for (let i = 0; i < HX_FRAME_SIZE; i++) {
        if (!Number.isFinite(output[i])) throw micError('wasm-invalid', 'self-test output invalid');
      }
      if (reset(handle) !== 0) throw micError('wasm-invalid', 'self-test reset failed');
      if (process(0) >= 0 || reset(0) === 0) {
        throw micError('abi-mismatch', 'invalid handle not rejected');
      }
    } finally {
      destroy(handle);
    }
  } catch (e) {
    if (e instanceof MicError) throw e;
    throw micError('wasm-invalid', e instanceof Error ? e.message : String(e));
  }
  return { abiVersion, frameSize, imports: importNames, exports: exportNames };
}

