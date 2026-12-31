import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { selectRoleEndpoints } from '../../tools/voice-e2e/windows/devices.mjs';
import { splitHostLine, START_MARKER_PREFIX } from '../../tools/voice-e2e/windows/host-protocol.mjs';
import { inspectDevices, playWav } from '../../tools/voice-e2e/windows/index.mjs';
import {
  findExistingOutputs,
  generateNoiseSamples,
  mixPcm16,
  prepareSamples,
  SAMPLE_NAMES,
} from '../../tools/voice-e2e/windows/prepare-samples.mjs';
import {
  decodeInt16Pcm,
  encodeInt16Pcm,
  encodePcm16Wav,
  parseWavBuffer,
  WAV_FORMAT,
} from '../../tools/voice-e2e/windows/wav.mjs';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WINDOWS_DIR = path.join(ROOT, 'tools', 'voice-e2e', 'windows');
const PREPARE_SCRIPT = path.join(WINDOWS_DIR, 'prepare-samples.mjs');

test('index 导出要求的两个异步接口', () => {
  assert.equal(typeof inspectDevices, 'function');
  assert.equal(typeof playWav, 'function');
});

test('角色映射只匹配指定 Voicemeeter 播放端点', () => {
  const result = selectRoleEndpoints([
    { id: 0, name: 'Speakers (Realtek USB Audio)', channels: 2 },
    { id: 1, name: 'Voicemeeter Input (VB-Audio Voicemeeter VAIO)', channels: 2 },
    { id: 2, name: 'Voicemeeter Aux Input (VB-Audio Voicemeeter AUX VAIO)', channels: 2 },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.endpoints.A.id, 1);
  assert.equal(result.endpoints.B.id, 2);
  assert.equal(result.devices.length, 3);
});

test('缺少虚拟端点时不回退到实体或默认设备', () => {
  const result = selectRoleEndpoints([
    { id: 0, name: 'Speakers (Realtek USB Audio)', channels: 2 },
    { id: 1, name: 'Voicemeeter Input (VB-Audio Voicemeeter VAIO)', channels: 2 },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.endpoints.A.id, 1);
  assert.equal(result.endpoints.B, null);
  assert.match(result.reason, /B 路未找到/);

  const physicalOnly = selectRoleEndpoints([
    { id: 0, name: 'Speakers (Realtek USB Audio)', channels: 2 },
  ]);
  assert.equal(physicalOnly.ok, false);
  assert.equal(physicalOnly.endpoints.A, null);
  assert.equal(physicalOnly.endpoints.B, null);
});

test('拒绝模糊、重复或非前缀匹配的端点', () => {
  const duplicate = selectRoleEndpoints([
    { id: 0, name: 'Voicemeeter Input (VB-Audio Voicemeeter VAIO)' },
    { id: 1, name: 'Voicemeeter Input (VB-Audio Voicemeeter VAIO)' },
    { id: 2, name: 'Voicemeeter Aux Input (VB-Audio Voicemeeter AUX VAIO)' },
  ]);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.endpoints.A, null);
  assert.match(duplicate.reason, /多个/);

  const suffixOnly = selectRoleEndpoints([
    { id: 0, name: 'Speakers (Voicemeeter Input)' },
    { id: 1, name: 'Voicemeeter Input Mirror' },
  ]);
  assert.equal(suffixOnly.ok, false);
  assert.equal(suffixOnly.endpoints.A, null);
});

test('48 kHz PCM16 单声道 WAV 可往返解析，错误格式被拒绝', () => {
  const samples = new Int16Array(960);
  samples[0] = -32768;
  samples[1] = 32767;
  const wav = encodePcm16Wav(encodeInt16Pcm(samples));
  const parsed = parseWavBuffer(wav);
  assert.equal(parsed.sampleRate, 48000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.equal(parsed.durationMs, 20);
  assert.deepEqual(decodeInt16Pcm(wav, parsed.dataOffset, parsed.dataSize), samples);

  const stereo = Buffer.from(wav);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => parseWavBuffer(stereo), /channels=2/);

  const wrongRate = Buffer.from(wav);
  wrongRate.writeUInt32LE(44100, 24);
  assert.throws(() => parseWavBuffer(wrongRate), /sampleRate=44100/);

  const nonPcm = Buffer.from(wav);
  nonPcm.writeUInt16LE(3, 20);
  assert.throws(() => parseWavBuffer(nonPcm), /audioFormat=3/);
});

test('playWav 在调用设备前拒绝非法参数、已中止信号和损坏 WAV', async () => {
  await assert.rejects(playWav('C', 'C:\\x.wav'), /role 必须是 A 或 B/);
  await assert.rejects(playWav('A', 'relative.wav'), /绝对路径/);
  await assert.rejects(
    playWav('A', 'C:\\missing.wav', { onStart: 'not-a-function' }),
    /onStart 必须是函数/,
  );

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    playWav('A', path.join(os.tmpdir(), 'never-read.wav'), { signal: controller.signal }),
    (error) => error.name === 'AbortError',
  );

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'huixiang-windows-wav-'));
  const badFile = path.join(tempDir, 'bad.wav');
  try {
    await writeFile(badFile, Buffer.from('not a wav'));
    await assert.rejects(playWav('B', badFile), /WAV 不符合要求/);
  } finally {
    await unlink(badFile);
    await rmdir(tempDir);
  }
});

test('样本文件清单固定且完整', () => {
  assert.deepEqual(SAMPLE_NAMES, [
    'A1.wav',
    'A2.wav',
    'A3.wav',
    'B1.wav',
    'B2.wav',
    'B3.wav',
    'clean.wav',
    'soft.wav',
    'loud.wav',
    'fan.wav',
    'keys.wav',
    'fan-mix.wav',
    'keys-mix.wav',
  ]);
});

test('确定性噪声可复现且不同噪声互不相同', () => {
  const fanA = generateNoiseSamples('fan', 4800, 0x12345678);
  const fanB = generateNoiseSamples('fan', 4800, 0x12345678);
  const fanOther = generateNoiseSamples('fan', 4800, 0x12345679);
  const keysA = generateNoiseSamples('keys', 4800, 0x12345678);
  assert.deepEqual(fanA, fanB);
  assert.notDeepEqual(fanA, fanOther);
  assert.notDeepEqual(fanA, keysA);
  assert.throws(() => generateNoiseSamples('unknown', 10, 1), /不支持/);
});

test('PCM16 混合按固定增益叠加并钳位', () => {
  const voice = Int16Array.from([32767, -32768, 1000, -1000]);
  const noise = Int16Array.from([32767, -32768, 500, 500]);
  const mixed = mixPcm16(voice, noise, 1, 1);
  assert.deepEqual(Array.from(mixed), [32767, -32768, 1500, -500]);
  assert.throws(() => mixPcm16(voice, noise.subarray(0, 2), 1, 1), /短于人声/);
});

test('样本目标存在时在调用 SAPI 前拒绝覆盖', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'huixiang-windows-samples-'));
  const existing = path.join(tempDir, 'A1.wav');
  try {
    await writeFile(existing, Buffer.from('keep-me'));
    assert.deepEqual(await findExistingOutputs(tempDir), ['A1.wav']);
    await assert.rejects(prepareSamples(tempDir), /拒绝覆盖已有样本/);
    assert.equal(await readFile(existing, 'utf8'), 'keep-me');
  } finally {
    await unlink(existing);
    await rmdir(tempDir);
  }
});

test('样本准备命令的帮助入口不触发 SAPI 或设备', async () => {
  const { stdout, stderr } = await execFileAsync(process.execPath, [PREPARE_SCRIPT, '--help'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(stderr, '');
  assert.match(stdout, /--output/);
  assert.match(stdout, /不会下载或安装语音/);
});

test('固定格式常量保持 48k 单声道 16 位', () => {
  assert.deepEqual(WAV_FORMAT, {
    audioFormat: 1,
    channels: 1,
    sampleRate: 48000,
    bitsPerSample: 16,
    blockAlign: 2,
    byteRate: 96000,
  });
});

test('子进程启动标记可单独解析且不混入最终 JSON', () => {
  const startedAt = 1767225600123;
  assert.deepEqual(splitHostLine(`${START_MARKER_PREFIX}${startedAt}\r`), {
    type: 'start',
    startedAt,
  });
  assert.deepEqual(splitHostLine('{"ok":true,"startedAt":1,"endedAt":2}'), {
    type: 'payload',
    line: '{"ok":true,"startedAt":1,"endedAt":2}',
  });
  assert.deepEqual(splitHostLine(`${START_MARKER_PREFIX}bad`), {
    type: 'payload',
    line: `${START_MARKER_PREFIX}bad`,
  });
});

test('Windows 辅助脚本编码安全、无执行策略绕过且可离线解析编译', async () => {
  const hostScriptPath = path.join(WINDOWS_DIR, 'winmm-host.ps1');
  const sapiScriptPath = path.join(WINDOWS_DIR, 'sapi-synth.ps1');
  const hostBytes = await readFile(hostScriptPath);
  const sapiBytes = await readFile(sapiScriptPath);
  for (const bytes of [hostBytes, sapiBytes]) {
    const hasNonAscii = bytes.some((byte) => byte >= 0x80);
    if (hasNonAscii) {
      assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xef, 0xbb, 0xbf]);
    }
  }
  const hostSource = hostBytes.toString('utf8').replace(/^\uFEFF/, '');
  const sapiSource = sapiBytes.toString('utf8').replace(/^\uFEFF/, '');
  assert.ok(hostSource.includes('Console.Out.WriteLine("HUIXIANG_WAVE_STARTED " + result.startedAt);'));
  assert.ok(hostSource.includes('Console.Out.Flush();'));

  const forbiddenPolicyFlag = ['-Execution', 'Policy'].join('');
  for (const relative of ['index.mjs', 'prepare-samples.mjs', 'winmm-host.ps1', 'sapi-synth.ps1']) {
    const source = await readFile(path.join(WINDOWS_DIR, relative), 'utf8');
    assert.equal(source.toLowerCase().includes(forbiddenPolicyFlag.toLowerCase()), false);
  }

  const csharpMatch = hostSource.match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/);
  assert.ok(csharpMatch, '未找到 WinMM C# 源码块');

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'huixiang-windows-ps-'));
  const csharpFile = path.join(tempDir, 'winmm-host.cs');
  try {
    await writeFile(csharpFile, csharpMatch[1], 'utf8');
    const quote = (value) => `'${value.replaceAll("'", "''")}'`;
    const command = [
      `Add-Type -Path ${quote(csharpFile)}`,
      '$tokens = $null',
      '$errors = $null',
      `[void][System.Management.Automation.Language.Parser]::ParseFile(${quote(hostScriptPath)}, [ref]$tokens, [ref]$errors)`,
      'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
      `[void][System.Management.Automation.Language.Parser]::ParseFile(${quote(sapiScriptPath)}, [ref]$tokens, [ref]$errors)`,
      'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
    ].join('; ');
    const powershell = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    await execFileAsync(
      powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true },
    );
  } finally {
    await unlink(csharpFile);
    await rmdir(tempDir);
  }
});
