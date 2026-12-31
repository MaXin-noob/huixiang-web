// 下行语音：网关送来裸 Opus 帧，WebCodecs 解码，Web Audio 排程播放。
// 每个说话人独立维护解码和有界播放队列。
import { DEFAULT_GAIN, clampGain } from './gain';
import { createAudioContext } from './context';
import type { SinkableAudioContext } from './devices';
import { planPlayout, type PlayoutFrame, type ScheduledFrame } from './playout';

const AudioDecoderCtor: typeof AudioDecoder | undefined = (
  globalThis as Record<string, unknown>
).AudioDecoder as typeof AudioDecoder | undefined;
const EncodedAudioChunkCtor: typeof EncodedAudioChunk | undefined = (
  globalThis as Record<string, unknown>
).EncodedAudioChunk as typeof EncodedAudioChunk | undefined;

/** OpusHead（19 字节）：WebCodecs 的 opus 解码器要这个 description 才肯工作。 */
const OPUS_HEAD = new Uint8Array([
  0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, // "OpusHead"
  1, 2, 0, 0, // version, channel count, pre-skip
  0x80, 0xbb, 0, 0, // 48000 little-endian
  0, 0, 0, // output gain, mapping family
]);

const MAX_PENDING = 6;
const KEEP_PENDING = 2;
const PACKET_US = 20000;
export const webCodecsAvailable = () => !!AudioDecoderCtor && !!EncodedAudioChunkCtor;

interface Packet {
  opus: Uint8Array;
  timestamp: number;
  talkEpoch: number;
}

interface Frame extends PlayoutFrame {
  buffer: AudioBuffer;
  peak: number;
}

interface Source extends ScheduledFrame<Frame> {
  node: AudioBufferSourceNode;
  cancelled: boolean;
}

interface Person {
  decoder: AudioDecoder | null;
  gain: GainNode;
  codec: number;
  ts: number;
  pending: Packet[];
  sources: Source[];
  softSince: number | null;
  talkEpoch: number;
  lastEpoch: number | null;
}

export class VoicePlayer {
  private ctx: AudioContext;
  private master: GainNode;
  private people = new Map<number, Person>();
  private volumes = new Map<number, number>();
  private closed = false;
  /** 扬声器总音量（0–2），静音时临时归零，取消静音后回到这个值。 */
  private outputVolume = 1;
  private muted = false;

  constructor(private readonly onLevel?: (clientId: number, level: number) => void) {
    this.ctx = createAudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.ctx.addEventListener('statechange', () => {
      if (this.ctx.state !== 'running') this.clearPeople();
    });
  }

  /** 浏览器要求用户操作后才能出声。 */
  resume() {
    if (!this.closed && this.ctx.state === 'suspended') {
      this.clearPeople();
      void this.ctx.resume().catch(() => {});
    }
  }

  /** 成功切换输出时，旧设备上的排程和解码工作均失效。失败则保留原来的通话。 */
  async setOutputDevice(deviceId: string): Promise<void> {
    const ctx = this.ctx as SinkableAudioContext;
    if (typeof ctx.setSinkId !== 'function') {
      throw new Error('当前环境不支持切换扬声器设备');
    }
    await ctx.setSinkId(deviceId.trim());
    this.clearPeople();
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.master.gain.value = muted ? 0 : this.outputVolume;
  }

  setOutputVolume(volume: number) {
    this.outputVolume = clampGain(volume);
    if (!this.muted) this.master.gain.value = this.outputVolume;
  }

  setVolume(clientId: number, volume: number) {
    const v = clampGain(volume);
    const prev = this.volumes.get(clientId);
    this.volumes.set(clientId, v);
    const p = this.people.get(clientId);
    if (p && prev !== v) p.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  syncVolumes(entries: Array<{ id: number, volume: number }>) {
    const keep = new Set<number>();
    for (const { id, volume } of entries) {
      keep.add(id);
      this.setVolume(id, volume);
    }
    for (const id of [...this.people.keys()]) {
      if (!keep.has(id)) this.forget(id);
    }
    for (const id of [...this.volumes.keys()]) {
      if (!keep.has(id)) this.volumes.delete(id);
    }
  }

  /** 一帧 Opus。空帧结束当前话段；不打断有效的尾音。 */
  play(clientId: number, codec: number, opus: Uint8Array) {
    if (this.closed) return;
    if (opus.length === 0) {
      const p = this.people.get(clientId);
      if (p) p.talkEpoch++;
      return;
    }
    this.resume();
    // 时钟挂起时不积攒旧语音；恢复后从实时声音开始。
    if (this.ctx.state !== 'running' || !webCodecsAvailable()) return;

    const p = this.person(clientId, codec);
    if (!p) return;
    const packet = { opus, timestamp: p.ts, talkEpoch: p.talkEpoch };
    p.ts += PACKET_US;
    try {
      if (p.pending.length >= MAX_PENDING) {
        // 连底层尚未回调的工作一起计数；仅 decodeQueueSize 不包含所有在途工作。
        if (!this.restartDecoder(clientId, p, p.pending.slice(-(KEEP_PENDING - 1)))) return;
      }
      this.submit(p, packet);
    } catch {
      this.dispose(clientId);
    }
  }

  private person(clientId: number, codec: number): Person | null {
    const existing = this.people.get(clientId);
    if (existing) {
      if (existing.codec === codec) return existing;
      this.dispose(clientId);
    }
    const gain = this.ctx.createGain();
    gain.gain.value = this.volumes.get(clientId) ?? DEFAULT_GAIN;
    gain.connect(this.master);
    const p: Person = {
      decoder: null, gain, codec, ts: 0, pending: [], sources: [],
      softSince: null, talkEpoch: 0, lastEpoch: null,
    };
    this.people.set(clientId, p);
    if (!this.restartDecoder(clientId, p, [])) return null;
    return p;
  }

  private submit(p: Person, packet: Packet) {
    const Chunk = EncodedAudioChunkCtor;
    if (!Chunk || !p.decoder) throw new Error('解码器不可用');
    p.pending.push(packet);
    p.decoder.decode(new Chunk({
      type: 'key', timestamp: packet.timestamp, duration: PACKET_US, data: packet.opus,
    }));
  }

  // 用解码器实例作为代次，关闭旧实例前先撤销身份。迟到的输出只能 close。
  private restartDecoder(clientId: number, p: Person, retain: Packet[]): boolean {
    const previous = p.decoder;
    p.decoder = null;
    p.pending = [];
    try { previous?.close(); } catch { /* already closed */ }
    const Decoder = AudioDecoderCtor;
    if (!Decoder) {
      this.dispose(clientId);
      return false;
    }
    let decoder: AudioDecoder | null = null;
    try {
      decoder = new Decoder({
        output: data => {
          if (this.people.get(clientId) !== p || p.decoder !== decoder) {
            data.close();
            return;
          }
          this.render(data, clientId, p);
        },
        error: () => {
          if (this.people.get(clientId) === p && p.decoder === decoder) this.dispose(clientId);
        },
      });
      p.decoder = decoder;
      decoder.configure({
        codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: OPUS_HEAD,
      });
      for (const packet of retain) this.submit(p, packet);
      return true;
    } catch {
      this.dispose(clientId);
      return false;
    }
  }

  private render(data: AudioData, clientId: number, p: Person) {
    try {
      // WebCodecs 的时间戳换算可能有 1 微秒舍入。
      const index = p.pending.findIndex(packet => Math.abs(packet.timestamp - data.timestamp) <= 1);
      if (index < 0) return;
      const packet = p.pending.splice(index, 1)[0];
      if (this.ctx.state !== 'running') return;
      const frames = data.numberOfFrames;
      const rate = data.sampleRate;
      if (!Number.isFinite(rate) || rate <= 0 || frames <= 0) return;
      const buffer = this.ctx.createBuffer(data.numberOfChannels, frames, rate);
      let peak = 0;
      for (let c = 0; c < data.numberOfChannels; c++) {
        const plane = new Float32Array(frames);
        data.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
        if (c === 0) {
          for (let i = 0; i < frames; i += 16) peak = Math.max(peak, Math.abs(plane[i]));
        }
        buffer.copyToChannel(plane, c);
      }
      const frame: Frame = {
        sequence: packet.timestamp / PACKET_US, talkEpoch: packet.talkEpoch,
        duration: frames / rate, buffer, peak,
      };
      const now = this.ctx.currentTime;
      p.sources = p.sources.filter(source => source.end > now);
      const plan = planPlayout(now, p.sources, frame, p.softSince, p.lastEpoch !== frame.talkEpoch);
      p.softSince = plan.softSince;
      p.lastEpoch = frame.talkEpoch;
      for (const source of plan.cancel) this.cancelSource(p, source);
      for (const entry of plan.starts) this.schedule(clientId, p, entry.frame, entry.when);
      if (plan.recovered && p.pending.length) {
        this.restartDecoder(clientId, p, p.pending.slice(-KEEP_PENDING));
      }
    } catch {
      // 单帧失败不影响其他说话人；下一帧仍可继续。
    } finally {
      data.close();
    }
  }

  private schedule(clientId: number, p: Person, frame: Frame, when: number) {
    const src = this.ctx.createBufferSource();
    src.buffer = frame.buffer;
    src.connect(p.gain);
    const source: Source = { node: src, frame, start: when, end: when + frame.duration, cancelled: false };
    src.onended = () => {
      src.onended = null;
      const index = p.sources.indexOf(source);
      if (index >= 0) p.sources.splice(index, 1);
      try { src.disconnect(); } catch { /* already disconnected */ }
      // 被取消的音源及已结束话段不能在迟到的 ended 事件里重新点亮说话灯。
      if (!source.cancelled && this.people.get(clientId) === p &&
          this.ctx.currentTime + 0.003 >= source.end) {
        if (p.talkEpoch === frame.talkEpoch) this.onLevel?.(clientId, frame.peak);
      }
    };
    try {
      src.start(when);
      p.sources.push(source);
    } catch {
      source.cancelled = true;
      src.onended = null;
      try { src.disconnect(); } catch { /* already disconnected */ }
    }
  }

  private cancelSource(p: Person, source: Source) {
    source.cancelled = true;
    source.node.onended = null;
    const index = p.sources.indexOf(source);
    if (index >= 0) p.sources.splice(index, 1);
    try { source.node.stop(this.ctx.currentTime); } catch { /* already ended */ }
    try { source.node.disconnect(); } catch { /* already disconnected */ }
  }

  private dispose(clientId: number) {
    const p = this.people.get(clientId);
    if (!p) return;
    this.people.delete(clientId);
    const decoder = p.decoder;
    p.decoder = null;
    p.pending = [];
    for (const source of [...p.sources]) this.cancelSource(p, source);
    try { decoder?.close(); } catch { /* already closed */ }
    try { p.gain.disconnect(); } catch { /* already disconnected */ }
  }

  /** 有人离开服务器：把他的解码器和音量节点一起收掉。 */
  forget(clientId: number) {
    this.dispose(clientId);
    this.volumes.delete(clientId);
  }

  private clearPeople() {
    for (const id of [...this.people.keys()]) this.dispose(id);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearPeople();
    void this.ctx.close().catch(() => {});
  }
}
