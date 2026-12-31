import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectRoleEndpoints } from './devices.mjs';
import { splitHostLine } from './host-protocol.mjs';
import { readWavFile } from './wav.mjs';

const HOST_SCRIPT = fileURLToPath(new URL('./winmm-host.ps1', import.meta.url));
const INSPECT_TIMEOUT_MS = 15_000;

function abortError() {
  const error = new Error('播放已中止');
  error.name = 'AbortError';
  return error;
}

function timeoutError(message) {
  const error = new Error(message);
  error.name = 'TimeoutError';
  return error;
}

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const builtIn = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(builtIn) ? builtIn : 'powershell.exe';
}

function parsePayload(stdout) {
  const text = stdout.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).reverse();
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue;
      try {
        return JSON.parse(line);
      } catch {
        // 继续查找脚本输出的最后一段 JSON。
      }
    }
    return null;
  }
}

function runWinmmHost(action, extraArgs, { signal, timeoutMs, onStart }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-File',
      HOST_SCRIPT,
      '-Action',
      action,
      ...extraArgs,
    ];
    const child = spawn(powershellPath(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let stdoutRemainder = '';
    let payloadText = '';
    let aborted = false;
    let timedOut = false;
    let startNotified = false;
    let callbackFailed = false;
    let callbackError = null;
    let settled = false;
    let timer = null;

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback();
    };

    const stopChild = () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
    };

    const onAbort = () => {
      aborted = true;
      stopChild();
    };

    const handleOutputLine = (line) => {
      const parsed = splitHostLine(line);
      if (parsed.type === 'start') {
        if (startNotified) return;
        startNotified = true;
        if (typeof onStart === 'function') {
          try {
            onStart(parsed.startedAt);
          } catch (error) {
            callbackFailed = true;
            callbackError = error;
            stopChild();
          }
        }
        return;
      }
      if (parsed.line.trim()) {
        payloadText += `${payloadText ? '\n' : ''}${parsed.line}`;
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      stdoutRemainder += chunk;
      let newline = stdoutRemainder.indexOf('\n');
      while (newline >= 0) {
        handleOutputLine(stdoutRemainder.slice(0, newline));
        stdoutRemainder = stdoutRemainder.slice(newline + 1);
        newline = stdoutRemainder.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      finish(() => reject(error));
    });
    child.on('close', (code) => {
      finish(() => {
        if (stdoutRemainder) {
          handleOutputLine(stdoutRemainder);
          stdoutRemainder = '';
        }
        if (callbackFailed) {
          reject(callbackError);
          return;
        }
        if (aborted) {
          reject(abortError());
          return;
        }
        if (timedOut) {
          reject(timeoutError(`${action === 'play' ? '播放' : '端点枚举'}超时，已终止`));
          return;
        }
        const payload = parsePayload(payloadText);
        if (!payload) {
          const detail = stderr.trim() || stdout.trim() || `退出码 ${code}`;
          reject(new Error(`WinMM 辅助脚本失败：${detail}`));
          return;
        }
        resolve({ code, payload, stderr });
      });
    });
  });
}

async function enumerateWaveOut({ signal, timeoutMs = INSPECT_TIMEOUT_MS } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('仅支持 Windows');
  }
  const { code, payload } = await runWinmmHost('inspect', [], { signal, timeoutMs });
  if (code !== 0 || !payload.ok) {
    throw new Error(payload.error || 'WinMM 端点枚举失败');
  }
  return (Array.isArray(payload.devices) ? payload.devices : [])
    .map((device) => ({
      id: Number(device.id),
      name: typeof device.name === 'string' ? device.name : '',
      channels: Number(device.channels) || 0,
    }))
    .sort((left, right) => left.id - right.id);
}

export async function inspectDevices() {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      reason: '仅支持 Windows',
      devices: [],
      endpoints: { A: null, B: null },
    };
  }

  try {
    const devices = await enumerateWaveOut();
    return selectRoleEndpoints(devices);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      devices: [],
      endpoints: { A: null, B: null },
    };
  }
}

export async function playWav(role, file, { signal, onStart } = {}) {
  if (role !== 'A' && role !== 'B') {
    throw new TypeError('role 必须是 A 或 B');
  }
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new TypeError('file 必须是绝对路径');
  }
  if (onStart !== undefined && typeof onStart !== 'function') {
    throw new TypeError('onStart 必须是函数');
  }
  if (signal?.aborted) {
    throw abortError();
  }

  const wav = await readWavFile(file);
  if (signal?.aborted) {
    throw abortError();
  }

  const devices = await enumerateWaveOut({ signal });
  const selected = selectRoleEndpoints(devices);
  if (!selected.ok) {
    throw new Error(`无法播放 ${role} 路：${selected.reason}`);
  }
  const endpoint = selected.endpoints[role];
  const timeoutMs = Math.max(15_000, Math.ceil(wav.durationMs) + 10_000);
  const { code, payload } = await runWinmmHost(
    'play',
    [
      '-DeviceId',
      String(endpoint.id),
      '-ExpectedName',
      endpoint.name,
      '-File',
      file,
      '-DurationMs',
      String(Math.ceil(wav.durationMs)),
    ],
    { signal, timeoutMs, onStart },
  );

  if (code !== 0 || !payload.ok) {
    throw new Error(payload.error || 'waveOut 播放失败');
  }
  if (
    !Number.isFinite(payload.startedAt)
    || !Number.isFinite(payload.endedAt)
    || payload.endedAt < payload.startedAt
  ) {
    throw new Error('waveOut 未返回有效播放时间');
  }
  return {
    startedAt: payload.startedAt,
    endedAt: payload.endedAt,
  };
}
