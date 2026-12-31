// 原生 / WASM 对照用的最小运行器（纯 JS，不依赖浏览器或 Vite）。
// 适配算法与 src/audio/rnnoise/rnnoise-worklet.js 保持一致：
// 480 点固定延迟、*32768 / /32768、限幅、输入非有限值按 0。

export const FRAME_SIZE = 480;

function fillRandomBytes(view) {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(view);
    return;
  }
  let x = 0x9e3779b9;
  for (let i = 0; i < view.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    view[i] = x & 0xff;
  }
}

export function wasiImports(holder) {
  return {
    wasi_snapshot_preview1: {
      fd_prestat_get: () => 8,
      fd_prestat_dir_name: () => 8,
      proc_exit: (code) => {
        throw new Error(`rnnoise wasm exited with ${code}`);
      },
      random_get: (ptr, len) => {
        const memory = holder.memory;
        if (!memory || ptr < 0 || len < 0 || ptr + len > memory.buffer.byteLength) return 21;
        try {
          fillRandomBytes(new Uint8Array(memory.buffer, ptr, len));
          return 0;
        } catch {
          return 21;
        }
      },
    },
  };
}

export function instantiateRnnoise(module) {
  const holder = { memory: null };
  const instance = new WebAssembly.Instance(module, wasiImports(holder));
  const ex = instance.exports;
  let memory = ex.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    memory = Object.values(ex).find((v) => v instanceof WebAssembly.Memory);
  }
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('missing wasm memory');
  holder.memory = memory;
  if (typeof ex._initialize !== 'function') throw new Error('missing _initialize');
  ex._initialize();
  return { exports: ex, memory };
}

/** 创建一个独立句柄及与其绑定的 480 点适配状态。 */
export function createStream(wasm) {
  const ex = wasm.exports;
  const handle = ex.hx_create();
  if (!handle) throw new Error('hx_create failed');
  const inputPtr = ex.hx_input_ptr(handle);
  const outputPtr = ex.hx_output_ptr(handle);
  if (!inputPtr || !outputPtr) {
    ex.hx_destroy(handle);
    throw new Error('invalid buffer pointers');
  }
  let destroyed = false;
  let buffer = wasm.memory.buffer;
  let wasmIn = new Float32Array(buffer, inputPtr, FRAME_SIZE);
  let wasmOut = new Float32Array(buffer, outputPtr, FRAME_SIZE);
  const ready = new Float32Array(FRAME_SIZE);
  let position = 0;
  let frames = 0;
  const probabilities = [];

  const refresh = () => {
    if (wasm.memory.buffer === buffer) return;
    buffer = wasm.memory.buffer;
    if (
      inputPtr + FRAME_SIZE * 4 > buffer.byteLength ||
      outputPtr + FRAME_SIZE * 4 > buffer.byteLength
    ) {
      throw new Error('buffer out of range after memory growth');
    }
    wasmIn = new Float32Array(buffer, inputPtr, FRAME_SIZE);
    wasmOut = new Float32Array(buffer, outputPtr, FRAME_SIZE);
  };

  return {
    get frames() {
      return frames;
    },
    get position() {
      return position;
    },
    probabilities,
    process(samples) {
      if (destroyed) throw new Error('handle destroyed');
      const out = new Float32Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        refresh();
        out[i] = ready[position];
        let sample = samples[i];
        if (!Number.isFinite(sample)) sample = 0;
        let scaled = sample * 32768;
        if (scaled > 32767) scaled = 32767;
        else if (scaled < -32768) scaled = -32768;
        wasmIn[position] = scaled;
        position++;
        if (position === FRAME_SIZE) {
          const prob = ex.hx_process(handle);
          if (!Number.isFinite(prob) || prob < 0) {
            throw new Error(`model process failed at frame ${frames}: ${prob}`);
          }
          probabilities.push(prob);
          for (let k = 0; k < FRAME_SIZE; k++) {
            let value = wasmOut[k] / 32768;
            if (!Number.isFinite(value)) value = 0;
            else if (value > 1) value = 1;
            else if (value < -1) value = -1;
            ready[k] = value;
          }
          position = 0;
          frames++;
        }
      }
      return out;
    },
    reset() {
      if (destroyed) throw new Error('handle destroyed');
      const ret = ex.hx_reset(handle);
      if (ret !== 0) throw new Error(`hx_reset failed: ${ret}`);
      ready.fill(0);
      position = 0;
      frames = 0;
      probabilities.length = 0;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ex.hx_destroy(handle);
    },
  };
}

export function runFresh(wasm, samples) {
  const stream = createStream(wasm);
  try {
    const output = stream.process(samples);
    return { output, probabilities: stream.probabilities.slice() };
  } finally {
    stream.destroy();
  }
}

export const DEFAULT_SEGMENTS = [
  [0, 9600],
  [9600, 33600],
  [33600, 48000],
  [48000, 76800],
  [76800, 96000],
];

function rmsRange(samples, from, to) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

export function compareWaveforms(wasmOut, nativeOut, segments = DEFAULT_SEGMENTS) {
  if (wasmOut.length !== nativeOut.length) {
    throw new Error(`length mismatch: wasm ${wasmOut.length} native ${nativeOut.length}`);
  }
  let maxAbsDiff = 0;
  let maxAbsDiffAt = -1;
  let sumSq = 0;
  let nonFinite = 0;
  let peakWasm = 0;
  let peakNative = 0;
  for (let i = 0; i < wasmOut.length; i++) {
    const w = wasmOut[i];
    const n = nativeOut[i];
    if (!Number.isFinite(w)) nonFinite++;
    if (Math.abs(w) > peakWasm) peakWasm = Math.abs(w);
    if (Math.abs(n) > peakNative) peakNative = Math.abs(n);
    const diff = Math.abs(w - n);
    if (diff > maxAbsDiff) {
      maxAbsDiff = diff;
      maxAbsDiffAt = i;
    }
    sumSq += diff * diff;
  }
  const length = wasmOut.length;
  const rmsWasm = rmsRange(wasmOut, 0, length);
  const rmsNative = rmsRange(nativeOut, 0, length);
  return {
    length,
    frames: Math.floor(length / FRAME_SIZE),
    maxAbsDiff,
    maxAbsDiffAt,
    rmse: Math.sqrt(sumSq / Math.max(1, length)),
    rmsWasm,
    rmsNative,
    rmsRatio: rmsNative === 0 ? (rmsWasm === 0 ? 1 : Number.POSITIVE_INFINITY) : rmsWasm / rmsNative,
    peakWasm,
    peakNative,
    nonFinite,
    segments: segments.map(([from, to]) => ({
      from,
      to,
      rmsWasm: rmsRange(wasmOut, from, to),
      rmsNative: rmsRange(nativeOut, from, to),
    })),
  };
}
