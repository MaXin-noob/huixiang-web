import { readFile, stat } from 'node:fs/promises';

export const WAV_FORMAT = Object.freeze({
  audioFormat: 1,
  channels: 1,
  sampleRate: 48000,
  bitsPerSample: 16,
  blockAlign: 2,
  byteRate: 96000,
});

function formatError(message) {
  return new Error(`WAV 不符合要求：${message}`);
}

export function parseWavBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw formatError('文件过短');
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw formatError('缺少 RIFF/WAVE 头');
  }

  let offset = 12;
  let format = null;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buffer.length) {
      throw formatError(`${id.trim() || '未知'} 块越界`);
    }
    if (id === 'fmt ') {
      if (size < 16) throw formatError('fmt 块过短');
      format = {
        audioFormat: buffer.readUInt16LE(start),
        channels: buffer.readUInt16LE(start + 2),
        sampleRate: buffer.readUInt32LE(start + 4),
        byteRate: buffer.readUInt32LE(start + 8),
        blockAlign: buffer.readUInt16LE(start + 12),
        bitsPerSample: buffer.readUInt16LE(start + 14),
      };
    } else if (id === 'data' && dataOffset < 0) {
      dataOffset = start;
      dataSize = size;
    }
    offset = start + size + (size & 1);
  }

  if (!format) throw formatError('缺少 fmt 块');
  if (dataOffset < 0) throw formatError('缺少 data 块');
  for (const [key, expected] of Object.entries(WAV_FORMAT)) {
    if (format[key] !== expected) {
      throw formatError(`${key}=${format[key]}，要求 ${expected}`);
    }
  }
  if (dataSize === 0 || dataSize % WAV_FORMAT.blockAlign !== 0) {
    throw formatError('PCM 数据为空或未按 16 位对齐');
  }

  return {
    ...format,
    dataOffset,
    dataSize,
    durationMs: (dataSize / WAV_FORMAT.byteRate) * 1000,
  };
}

export async function readWavFile(file) {
  const fileStat = await stat(file);
  if (!fileStat.isFile()) throw new Error('WAV 路径不是普通文件');
  const buffer = await readFile(file);
  return { ...parseWavBuffer(buffer), buffer };
}

export function encodePcm16Wav(pcmBytes) {
  if (!Buffer.isBuffer(pcmBytes) || pcmBytes.length === 0 || pcmBytes.length % 2 !== 0) {
    throw new Error('PCM16 字节数必须是非零偶数');
  }
  const wav = Buffer.alloc(44 + pcmBytes.length);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + pcmBytes.length, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(WAV_FORMAT.audioFormat, 20);
  wav.writeUInt16LE(WAV_FORMAT.channels, 22);
  wav.writeUInt32LE(WAV_FORMAT.sampleRate, 24);
  wav.writeUInt32LE(WAV_FORMAT.byteRate, 28);
  wav.writeUInt16LE(WAV_FORMAT.blockAlign, 32);
  wav.writeUInt16LE(WAV_FORMAT.bitsPerSample, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(pcmBytes.length, 40);
  pcmBytes.copy(wav, 44);
  return wav;
}

export function encodeInt16Pcm(samples) {
  const pcm = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    pcm.writeInt16LE(samples[index], index * 2);
  }
  return pcm;
}

export function decodeInt16Pcm(buffer, dataOffset, dataSize) {
  const samples = new Int16Array(dataSize / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = buffer.readInt16LE(dataOffset + index * 2);
  }
  return samples;
}
