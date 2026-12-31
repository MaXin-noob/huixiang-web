// 采集用的 AudioWorklet：把麦克风的浮点采样攒成 20ms（960 采样）一块，转成 16 位整数发回主线程。
// AudioWorklet 的全局环境里没有 TS、没有 import，所以这是个纯 JS 文件。
//
// 初始禁发：必须收到带 epoch 的 arm 消息后才开始采集；disarm 立即清空残块并作废旧批次。
// 回传使用结构化消息 { type: 'pcm', epoch, pcm }，继续转移 1,920 字节缓冲区。

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(960);
    this.filled = 0;
    this.armed = false;
    this.epoch = 0;
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'arm') {
        this.filled = 0;
        this.epoch = msg.epoch >>> 0;
        this.armed = this.epoch !== 0;
        this.port.postMessage({ type: 'armed', epoch: this.epoch, ok: this.armed });
      } else if (msg.type === 'disarm') {
        const old = this.epoch;
        this.armed = false;
        this.epoch = 0;
        this.filled = 0;
        this.block.fill(0);
        this.port.postMessage({ type: 'disarmed', epoch: old });
      } else if (msg.type === 'stats') {
        this.port.postMessage({
          type: 'stats',
          id: msg.id,
          armed: this.armed,
          epoch: this.epoch,
          filled: this.filled,
        });
      }
    };
  }

  process(inputs) {
    if (!this.armed) return true;
    const input = inputs[0];
    const channel = input && input[0];
    if (!channel) {
      // 输入通道消失时清空残块，避免恢复后把间断前的声音拼进新帧。
      this.filled = 0;
      this.block.fill(0);
      return true;
    }

    let i = 0;
    while (i < channel.length) {
      const take = Math.min(960 - this.filled, channel.length - i);
      this.block.set(channel.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;

      if (this.filled === 960) {
        const pcm = new Int16Array(960);
        for (let k = 0; k < 960; k++) {
          const v = this.block[k] < -1 ? -1 : this.block[k] > 1 ? 1 : this.block[k];
          pcm[k] = v < 0 ? v * 0x8000 : v * 0x7fff;
        }
        this.port.postMessage({ type: 'pcm', epoch: this.epoch, pcm: pcm.buffer }, [pcm.buffer]);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('huixiang-capture', CaptureProcessor);
export { CaptureProcessor };
