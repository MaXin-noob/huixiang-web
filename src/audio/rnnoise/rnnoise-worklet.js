// RNNoise 的 AudioWorklet 处理器（纯 JS，不能写 TS，也不能 import 其他模块）。
//
// 职责：
// 1. 持有当前会话独占的 WASM 实例（或测试注入的引擎替身）；
// 2. 把浏览器可变块长的 48 kHz 浮点采样适配成 480 点模型帧，固定引入 480 点调度延迟；
// 3. 幅值在 Web Audio [-1,1] 与模型 16 位尺度之间只转换一次；
// 4. 处理重置/清空/暂停/释放与一次性故障通知。

const HX_ABI_VERSION = 1;
const HX_FRAME_SIZE = 480;

// 与 rnnoise-build 清单一致的 WASI 导入实现。只提供实际被引用的导入；
// 未实现的导入不给空函数，LinkError 会让处理器直接失败。
function fillRandomBytes(view) {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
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

function createWasmImports(holder) {
  const wasi = {
    fd_prestat_get: () => 8,
    fd_prestat_dir_name: () => 8,
    proc_exit: (code) => {
      throw new Error('rnnoise wasm exited with ' + code);
    },
    random_get: (ptr, len) => {
      const mem = holder.memory;
      if (!mem || ptr < 0 || len < 0 || ptr + len > mem.buffer.byteLength) return 21;
      try {
        fillRandomBytes(new Uint8Array(mem.buffer, ptr, len));
        return 0;
      } catch {
        return 21;
      }
    },
  };
  return { wasi_snapshot_preview1: wasi };
}

function createWasmEngine(module) {
  if (!(module instanceof WebAssembly.Module)) throw new Error('missing wasm module');
  const holder = { memory: null };
  const instance = new WebAssembly.Instance(module, createWasmImports(holder));
  const ex = instance.exports;
  if (typeof ex.hx_create !== 'function') throw new Error('missing hx_create');
  let memory = ex.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    for (const key of Object.keys(ex)) {
      if (ex[key] instanceof WebAssembly.Memory) {
        memory = ex[key];
        break;
      }
    }
  }
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('missing wasm memory');
  holder.memory = memory;
  if (typeof ex._initialize !== 'function') throw new Error('missing _initialize');
  ex._initialize();
  const handle = ex.hx_create();
  if (!handle) throw new Error('hx_create failed');
  let inputPtr = ex.hx_input_ptr(handle);
  let outputPtr = ex.hx_output_ptr(handle);
  if (!inputPtr || !outputPtr) {
    ex.hx_destroy(handle);
    throw new Error('invalid buffer pointers');
  }
  if (inputPtr + HX_FRAME_SIZE * 4 > memory.buffer.byteLength ||
      outputPtr + HX_FRAME_SIZE * 4 > memory.buffer.byteLength) {
    ex.hx_destroy(handle);
    throw new Error('buffer out of range');
  }
  if ((inputPtr & 3) !== 0 || (outputPtr & 3) !== 0) {
    ex.hx_destroy(handle);
    throw new Error('unaligned buffer');
  }
  let buffer = memory.buffer;
  let wasmIn = new Float32Array(buffer, inputPtr, HX_FRAME_SIZE);
  let wasmOut = new Float32Array(buffer, outputPtr, HX_FRAME_SIZE);
  let destroyed = false;
  const refresh = () => {
    if (memory.buffer !== buffer) {
      buffer = memory.buffer;
      if (inputPtr + HX_FRAME_SIZE * 4 > buffer.byteLength ||
          outputPtr + HX_FRAME_SIZE * 4 > buffer.byteLength) {
        throw new Error('buffer out of range after growth');
      }
      wasmIn = new Float32Array(buffer, inputPtr, HX_FRAME_SIZE);
      wasmOut = new Float32Array(buffer, outputPtr, HX_FRAME_SIZE);
    }
  };
  return {
    abiVersion: typeof ex.hx_abi_version === 'function' ? ex.hx_abi_version() : -1,
    frameSize: typeof ex.hx_frame_size === 'function' ? ex.hx_frame_size() : -1,
    input: wasmIn,
    output: wasmOut,
    process(input) {
      if (destroyed) return -1;
      refresh();
      wasmIn.set(input);
      const p = ex.hx_process(handle);
      wasmOut = wasmOut;
      return p;
    },
    readOutput(target) {
      refresh();
      target.set(wasmOut);
    },
    reset() {
      if (destroyed) return -1;
      refresh();
      wasmIn.fill(0);
      wasmOut.fill(0);
      return ex.hx_reset(handle);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        ex.hx_destroy(handle);
      } catch {
        // 尽力释放，句柄已失效时不再重复释放
      }
    },
  };
}

// 单元测试可注入的替身引擎：process(input, output) 返回语音概率（>=0）。
function createTestEngine(spec) {
  const input = new Float32Array(HX_FRAME_SIZE);
  const output = new Float32Array(HX_FRAME_SIZE);
  return {
    abiVersion: spec.abiVersion === undefined ? HX_ABI_VERSION : spec.abiVersion,
    frameSize: spec.frameSize === undefined ? HX_FRAME_SIZE : spec.frameSize,
    input,
    output,
    process: (frame) => {
      if (frame) input.set(frame);
      if (typeof spec.process === 'function') return spec.process(input, output);
      output.set(input);
      return 0.5;
    },
    readOutput: (target) => target.set(output),
    reset: () => (typeof spec.reset === 'function' ? spec.reset() : 0),
    destroy: () => {
      if (typeof spec.destroy === 'function') spec.destroy();
    },
  };
}

class HxRnnoiseProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opt = (options && options.processorOptions) || {};
    this.version = typeof opt.version === 'string' ? opt.version : '';
    this.engine = null;
    this.active = false;
    this.failed = false;
    this.disposed = false;
    this.discontinuity = false;
    this.position = 0;
    this.input = new Float32Array(HX_FRAME_SIZE);
    this.readyOutput = new Float32Array(HX_FRAME_SIZE);
    this.invalidCount = 0;
    this.frames = 0;
    this.port.onmessage = (event) => this.onControl(event.data);

    try {
      if (opt.sampleRate !== undefined && opt.sampleRate !== 48000) {
        throw Object.assign(new Error('sampleRate must be 48000'), { hxCode: 'unsupported' });
      }
      if (opt.testEngine) {
        this.engine = createTestEngine(opt.testEngine);
      } else {
        this.engine = createWasmEngine(opt.module);
      }
      if (this.engine.abiVersion !== HX_ABI_VERSION || this.engine.frameSize !== HX_FRAME_SIZE) {
        throw Object.assign(new Error('abi or frame size mismatch'), { hxCode: 'abi-mismatch' });
      }
      // 静音自检帧：模型必须返回有限且非负的概率；结束后重置，不携带自检状态。
      const testIn = new Float32Array(HX_FRAME_SIZE);
      const testOut = new Float32Array(HX_FRAME_SIZE);
      const p = this.engine.process(testIn);
      this.engine.readOutput(testOut);
      if (!Number.isFinite(p) || p < 0) throw new Error('self-test frame failed');
      for (let i = 0; i < HX_FRAME_SIZE; i++) {
        if (!Number.isFinite(testOut[i])) throw new Error('self-test output not finite');
      }
      if (this.engine.reset() !== 0) throw new Error('self-test reset failed');
      this.clearBuffers();
      this.port.postMessage({
        type: 'ready',
        abiVersion: HX_ABI_VERSION,
        frameSize: HX_FRAME_SIZE,
        version: this.version,
        sampleRate: opt.sampleRate === undefined ? 48000 : opt.sampleRate,
      });
    } catch (e) {
      this.fail(e && e.hxCode ? e.hxCode : 'abi-mismatch', e);
    }
  }

  clearBuffers() {
    this.position = 0;
    this.input.fill(0);
    this.readyOutput.fill(0);
  }

  /** 清空帧适配队列与模型历史；失败时锁死并只通知一次。 */
  resetEngine() {
    if (!this.engine) return false;
    const ret = this.engine.reset();
    if (ret !== 0) {
      this.fail('processor-error', new Error('reset failed'));
      return false;
    }
    this.clearBuffers();
    this.discontinuity = false;
    return true;
  }

  fail(code, error) {
    if (this.failed) return;
    this.failed = true;
    this.active = false;
    this.clearBuffers();
    const engine = this.engine;
    this.engine = null;
    if (engine) {
      try {
        engine.destroy();
      } catch {
        // 已失效的引擎不再重复释放
      }
    }
    const message = error instanceof Error ? error.message : String(error || code);
    try {
      this.port.postMessage({ type: 'error', code, message, version: this.version });
    } catch {
      // 端口已经关闭
    }
  }

  onControl(msg) {
    if (this.disposed) return;
    if (msg === 'pause' || (msg && msg.type === 'pause')) {
      this.active = false;
      return;
    }
    if (msg === 'activate' || (msg && msg.type === 'activate')) {
      if (!this.failed && this.engine) this.active = true;
      return;
    }
    if (msg && msg.type === 'reset') {
      const id = msg.id;
      if (this.failed) {
        this.port.postMessage({ type: 'reset-done', id, ok: false });
        return;
      }
      this.active = false;
      const ok = this.resetEngine();
      if (ok) this.port.postMessage({ type: 'reset-done', id, ok: true });
      return;
    }
    if (msg && msg.type === 'arm') {
      // 每次新发言：先彻底清空，再开始吸收新样本；已失败的处理器不再恢复。
      if (this.failed || !this.engine) {
        this.port.postMessage({ type: 'armed', epoch: msg.epoch, ok: false });
        return;
      }
      const ok = this.resetEngine();
      if (!ok) return;
      this.active = true;
      this.port.postMessage({ type: 'armed', epoch: msg.epoch, ok: true });
      return;
    }
    if (msg && msg.type === 'disarm') {
      this.active = false;
      if (!this.failed && this.engine) {
        if (!this.resetEngine()) return;
      }
      this.port.postMessage({ type: 'disarmed', epoch: msg.epoch });
      return;
    }
    if (msg && msg.type === 'dispose') {
      this.active = false;
      this.disposed = true;
      const engine = this.engine;
      this.engine = null;
      if (engine) {
        try {
          engine.destroy();
        } catch {
          // 忽略重复释放
        }
      }
      this.port.postMessage({ type: 'disposed' });
      return;
    }
    if (msg && msg.type === 'stats') {
      this.port.postMessage({
        type: 'stats',
        id: msg.id,
        frames: this.frames,
        position: this.position,
        invalidCount: this.invalidCount,
        failed: this.failed,
        active: this.active,
      });
    }
  }

  process(inputs, outputs) {
    const output = outputs && outputs[0];
    if (!output || !output[0]) return true;
    for (let c = 1; c < output.length; c++) output[c].fill(0);
    const out = output[0];
    out.fill(0);
    if (this.disposed || this.failed || !this.active) return true;
    const input = inputs && inputs[0];
    const ch = input && input[0];
    if (!ch) {
      // 输入通道突然消失：当次静音并清空历史，恢复后从干净状态开始，避免旧音泄漏。
      if (this.engine && !this.resetEngine()) return true;
      this.discontinuity = true;
      return true;
    }
    if (this.discontinuity) {
      if (!this.resetEngine()) return true;
      this.discontinuity = false;
    }
    const n = Math.min(out.length, ch.length);
    try {
      for (let i = 0; i < n; i++) {
        out[i] = this.readyOutput[this.position];
        let sample = ch[i];
        if (!Number.isFinite(sample)) {
          sample = 0;
          this.invalidCount++;
        }
        let scaled = sample * 32768;
        if (scaled > 32767) scaled = 32767;
        else if (scaled < -32768) scaled = -32768;
        this.input[this.position] = scaled;
        this.position++;
        if (this.position === HX_FRAME_SIZE) {
          const prob = this.engine.process(this.input);
          if (!Number.isFinite(prob) || prob < 0) {
            out.fill(0);
            this.fail('processor-error', new Error('model process failed'));
            return true;
          }
          this.engine.readOutput(this.readyOutput);
          for (let k = 0; k < HX_FRAME_SIZE; k++) {
            let v = this.readyOutput[k] / 32768;
            if (!Number.isFinite(v)) v = 0;
            else if (v > 1) v = 1;
            else if (v < -1) v = -1;
            this.readyOutput[k] = v;
          }
          this.position = 0;
          this.frames++;
        }
      }
    } catch (e) {
      out.fill(0);
      this.fail('processor-error', e);
    }
    return true;
  }
}

registerProcessor('hx-rnnoise', HxRnnoiseProcessor);
export { HxRnnoiseProcessor };

