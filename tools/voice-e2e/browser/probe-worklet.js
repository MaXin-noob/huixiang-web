// Active only for a selected, post-gain source. Push 40 ms at a time, including silence.
class VoiceProbe extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Int16Array(1920)
    this.cursor = 0
  }
  process(inputs) {
    const mono = inputs[0]?.[0]
    for (let i = 0; i < 128; i++) {
      const s = mono?.[i] ?? 0
      this.samples[this.cursor++] = Math.max(-32768, Math.min(32767, s * 32768))
      if (this.cursor === this.samples.length) {
        this.port.postMessage({ pcm: this.samples, frame: currentFrame + i + 1 - this.cursor }, [this.samples.buffer])
        this.samples = new Int16Array(1920)
        this.cursor = 0
      }
    }
    return true
  }
}
registerProcessor('voice-probe', VoiceProbe)
