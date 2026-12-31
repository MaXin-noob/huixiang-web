// RNNoise 资源加载器：按资产版本并发去重、限时、校验，失败清掉失效 Promise。
// 计时到期只让当前调用失效；底层加载仍可被其他调用方复用，迟到的结果不会挂到已过期的图上。

import { RNNOISE_MANIFEST } from './manifest.ts';
import { probeRnnoiseModule, type RnnoiseProbeResult } from './probe.ts';
import { MicError, classifyMicError, micError } from '../mic-processing.ts';

export interface RnnoiseAssetSpec {
  url: string;
  version: string;
}

export interface RnnoiseLoaderEnv {
  fetch: typeof fetch;
  compileStreaming?: (response: Response) => Promise<WebAssembly.Module>;
  compile: (bytes: Uint8Array) => Promise<WebAssembly.Module>;
}

export interface RnnoiseLoadOptions {
  env?: Partial<RnnoiseLoaderEnv>;
  timeoutMs?: number;
}

export interface LoadedRnnoise {
  module: WebAssembly.Module;
  version: string;
  abiVersion: number;
  frameSize: number;
  probe: RnnoiseProbeResult;
}

export const DEFAULT_RNNOISE_TIMEOUT_MS = 3000;

const cache = new Map<string, Promise<{ module: WebAssembly.Module; probe: RnnoiseProbeResult }>>();

export function clearRnnoiseAssetCache(): void {
  cache.clear();
}

export function rnnoiseAssetSpec(url: string): RnnoiseAssetSpec {
  return { url, version: RNNOISE_MANIFEST.version };
}

function defaultEnv(): RnnoiseLoaderEnv {
  const wasm = WebAssembly as typeof WebAssembly & {
    compileStreaming?: (response: Response) => Promise<WebAssembly.Module>;
  };
  return {
    fetch: globalThis.fetch.bind(globalThis),
    compileStreaming:
      typeof wasm.compileStreaming === 'function'
        ? wasm.compileStreaming.bind(wasm)
        : undefined,
    compile: (bytes) => WebAssembly.compile(bytes as BufferSource),
  };
}

function contentTypeOf(res: Response): string {
  try {
    return (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  } catch {
    return '';
  }
}

function looksLikeHtml(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length && i < 32 && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
    i++;
  }
  if (i >= bytes.length) return false;
  if (bytes[i] === 0x3c) return true; // '<'
  return false;
}

function isWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw micError('wasm-invalid', 'SHA-256 unavailable');
  }
  const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0');
  return out;
}

async function fetchAndCompile(spec: RnnoiseAssetSpec, env: RnnoiseLoaderEnv): Promise<WebAssembly.Module> {
  let response: Response;
  try {
    response = await env.fetch(spec.url);
  } catch (e) {
    throw micError('asset-fetch', e instanceof Error ? e.message : String(e));
  }
  if (!response || !response.ok) {
    throw micError('asset-fetch', `HTTP ${response?.status ?? 0}`);
  }
  const contentType = contentTypeOf(response);
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    throw micError('asset-fetch', 'unexpected html response');
  }
  let bytesPromise: Promise<Uint8Array>;
  let streamTask: Promise<{ ok: true; module: WebAssembly.Module } | { ok: false; error: unknown }> | null =
    null;
  if (contentType === 'application/wasm' && env.compileStreaming) {
    const clone = response.clone();
    bytesPromise = clone.arrayBuffer().then((buffer) => new Uint8Array(buffer));
    streamTask = env.compileStreaming(response).then(
      (module) => ({ ok: true as const, module }),
      (error: unknown) => ({ ok: false as const, error }),
    );
  } else {
    bytesPromise = response.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  let bytes: Uint8Array;
  try {
    bytes = await bytesPromise;
  } catch (e) {
    throw micError('asset-fetch', e instanceof Error ? e.message : String(e));
  }
  if (looksLikeHtml(bytes)) throw micError('asset-fetch', 'html body instead of wasm');
  if (!isWasmMagic(bytes)) throw micError('wasm-invalid', 'bad wasm magic');
  if (bytes.byteLength !== RNNOISE_MANIFEST.wasmSize) {
    throw micError('wasm-invalid', `unexpected wasm size ${bytes.byteLength}`);
  }
  let digest: string;
  try {
    digest = await sha256Hex(bytes);
  } catch (e) {
    if (e instanceof MicError) throw e;
    throw micError('wasm-invalid', e instanceof Error ? e.message : String(e));
  }
  if (digest !== RNNOISE_MANIFEST.wasmSha256) {
    throw micError('wasm-invalid', 'wasm sha256 mismatch');
  }
  if (streamTask) {
    const streamed = await streamTask;
    if (streamed.ok) return streamed.module;
  }
  try {
    return await env.compile(bytes);
  } catch (e) {
    throw micError('wasm-invalid', e instanceof Error ? e.message : String(e));
  }
}

function timeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  if (!(ms > 0) || ms === Number.POSITIVE_INFINITY) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(micError('asset-timeout', `timeout after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 加载、编译并校验当前资产版本的 WASM 模块。
 * 成功结果按 version + url 缓存；失败会清掉缓存里的失效 Promise，允许下次重试。
 */
export async function loadRnnoiseModule(
  spec: RnnoiseAssetSpec,
  options: RnnoiseLoadOptions = {},
): Promise<LoadedRnnoise> {
  const env: RnnoiseLoaderEnv = { ...defaultEnv(), ...options.env };
  const key = `${spec.version}|${spec.url}`;
  let task = cache.get(key);
  if (!task) {
    const created = (async () => {
      const module = await fetchAndCompile(spec, env);
      const probe = await probeRnnoiseModule(module);
      return { module, probe };
    })();
    task = created;
    cache.set(key, created);
    created.catch(() => {
      if (cache.get(key) === created) cache.delete(key);
    });
  }
  try {
    const result = await timeout(task, options.timeoutMs ?? DEFAULT_RNNOISE_TIMEOUT_MS);
    return {
      module: result.module,
      version: spec.version,
      abiVersion: result.probe.abiVersion,
      frameSize: result.probe.frameSize,
      probe: result.probe,
    };
  } catch (e) {
    if (e instanceof MicError) throw e;
    const code = classifyMicError(e, 'model');
    throw micError(code === 'unknown' ? 'asset-fetch' : code, e instanceof Error ? e.message : String(e));
  }
}

