// Imported by the isolated development server only, never by the normal Vite config.
import { checkTarget, exactInput, pair } from '../policy.mjs'

let config, role, device, app, bound, input, calibration, player, tap, fatal, lease, timer, restore
const contexts = new Set()
const tracks = new Set()
const onHide = () => stop('页面已关闭')
let inRecovery = false
let permitted = false
let stopped = false
let recording = false
let sequence = 0
let chunks = [], events = []
let audioStart, recordStart, lastFrame
const counts = { frames:0, gate:0, sent:0, empty:0, received:0, decoded:0, scheduled:0, played:0, skipped:0, rendered:0, suppressed:0, lamp:0 }
let mutedAt, lastGate, lastSent, lastDecoded, lastScheduled, lastMode
const now = () => performance.timeOrigin + performance.now()
const active = () => !fatal && !stopped && now() < lease && now() < config.deadline

function note(type, values = {}) {
  if (events.length > 2048) { stop('事件队列溢出'); return }
  events.push({ at:now(), type, ...values })
}

function stop(reason) {
  if (stopped) return
  stopped = true
  fatal ||= reason
  clearInterval(timer)
  bound = null
  recording = permitted = false
  unplug()
  window.removeEventListener('pagehide', onHide)
  for (const track of tracks) track.stop()
  try { app?.disconnect() } finally {
    for (const ctx of contexts) if (ctx.state !== 'closed') void ctx.close().catch(()=>{})
    restore?.()
  }
}

function requireActive() {
  if (!active()) {
    stop('运行已过期')
    throw Error(fatal)
  }
}

function unplug() {
  if (tap) {
    try { tap.source.disconnect(tap.node) } catch { /* source disposed */ }
    tap.node.port.onmessage = null
    tap.node.disconnect()
    tap.node.port.close()
    tap = null
  }
}

function observe(source, context) {
  unplug()
  const node = new AudioWorkletNode(context, 'voice-probe', { channelCount:1, channelCountMode:'explicit' })
  tap = { source, node }
  node.onprocessorerror = () => stop('取样工作线程异常')
  node.port.onmessage = ({data:{pcm,frame}}) => {
    if (!recording || tap?.node !== node || frame < audioStart) return
    if (!active() || (!calibration && !checkBound())) { stop('录音许可已失效'); return }
    if (chunks.length >= 750 || (lastFrame != null && frame !== lastFrame + pcm.length)) {
      stop('录音缓冲溢出或取样不连续')
      return
    }
    if (!chunks.length) recordStart = now() + (frame / context.sampleRate - context.currentTime) * 1000
    lastFrame = frame
    chunks.push(pcm)
    counts.rendered += pcm.length
  }
  source.connect(node)
  node.connect(context.destination) // worklet output is always silence
}

function silentContext(options) {
  const ctx = new AudioContext({ ...options, sampleRate:48000, sinkId:{type:'none'} })
  if (ctx.sinkId?.type !== 'none' || !ctx.audioWorklet || ctx.sampleRate !== 48000) {
    void ctx.close()
    throw Error('无法确认 48 kHz 静默输出')
  }
  contexts.add(ctx)
  ctx.onstatechange = () => { if (ctx.state==='closed') contexts.delete(ctx) }
  ctx.onsinkchange = () => { if (ctx.sinkId?.type !== 'none') stop('输出设备变化') }
  return ctx
}

async function setupContext(ctx) {
  await ctx.resume()
  await ctx.audioWorklet.addModule('/__probe-worklet.js')
  if (ctx.state !== 'running') throw Error('音频上下文未运行')
}

function validate(stream) {
  const track = stream.getAudioTracks()[0]
  if (!active() || stream.getTracks().length !== 1 || !track || track.readyState !== 'live' ||
      track.getSettings().deviceId !== device || exactLabel(track) !== device) {
    stream.getTracks().forEach(t => t.stop())
    stop('虚拟设备身份不符')
    throw Error(fatal)
  }
  tracks.add(track)
  input = track
  track.onended = () => { if (input === track) stop('虚拟设备已断开') }
  const { noiseSuppression, echoCancellation, autoGainControl, sampleRate } = track.getSettings()
  if (sampleRate !== 48000) note('resample',{sampleRate})
  note('capture', { noiseSuppression, echoCancellation, autoGainControl, sampleRate })
  return stream
}

function exactLabel(track) {
  try { return exactInput([{kind:'audioinput',label:track.label,deviceId:track.getSettings().deviceId}],role) }
  catch { return null }
}

function current() {
  return pair(app?.state(), config, role)
}

function checkBound(state = app?.state()) {
  if (!bound) return false
  const live = pair(state, config, role)
  if (live?.own !== bound.own || live?.peer !== bound.peer || live?.codec !== bound.codec) {
    stop('频道、权限或成员变化')
    return false
  }
  return true
}

export const probe = {
  bind(api) {
    if (app?.ptt && !api.ptt) {
      probe.released = { at:now(), sent:counts.sent }
      note('release',probe.released)
    }
    app = api
    if (api.status && lastMode !== api.status) {
      lastMode = api.status
      note('processing',{status:lastMode})
    }
    const lit = bound && api.talking.has(bound.peer)
    if (lit && !probe.lit) { counts.lamp++; note('lamp-on') }
    if (!lit && probe.lit) note('lamp-off')
    probe.lit = lit
  },
  context:silentContext,
  connect(opts) {
    requireActive()
    if (!config.remote) throw Error('本地校准不得连接')
    try { checkTarget(opts, config.names[role]) } catch (err) { stop(err.message); throw err }
    counts.connections = (counts.connections ?? 0) + 1
    note('connect')
  },
  state(s) { if (bound) checkBound(s) },
  device() {
    requireActive()
    if (!device || !permitted || (!checkBound() && !inRecovery)) throw Error('未允许测试采集')
    return device
  },
  validate,
  unavailable(error) {
    stop('虚拟设备申请失败')
    throw error
  },
  frame(gate) {
    counts.frames++
    if (gate) counts.gate++
    if (lastGate !== gate) note('gate', {gate})
    lastGate = gate
  },
  allow() {
    if (!active() || !checkBound() || !permitted || input?.readyState !== 'live') {
      counts.suppressed++
      return false
    }
    return true
  },
  sent(size) {
    if (size) {
      counts.sent++
      if (lastSent == null) note('first-submit')
      lastSent = now()
    }
    else counts.empty++
  },
  receive(id, size) {
    if (!active() || !checkBound() || id !== bound.peer) return false
    if (size) counts.received++
    return true
  },
  gain(id, source, ctx) {
    if (active() && checkBound() && id === bound.peer) observe(source,ctx)
  },
  decoded(id) {
    if (bound?.peer !== id) return
    if (lastDecoded == null) note('first-decoded')
    lastDecoded = now()
    counts.decoded++
  },
  scheduled(id) {
    if (bound?.peer !== id) return
    if (lastScheduled == null) note('first-scheduled')
    lastScheduled = now()
    counts.scheduled++
  },
  played(id) { if (bound?.peer === id) counts.played++ },
  skipped(id, n) { if (bound?.peer === id && n > 0) counts.skipped += n },
  mute() {
    mutedAt = { at:now(), sent:counts.sent, suppressed:counts.suppressed }
    note('mute', mutedAt)
  },
}

function preferences() {
  // Do not touch consent, account data or preferences belonging to other origins.
  const prefs = { autoMicEnabled:'0', restoreMicState:'0', micMode:'open', micGain:'1', outputGain:'1',
    notify:'0', liveNotify:'0', volumes:'{}', outputDeviceId:'', mutePref:'', micDeviceId:device,
    micProcessing:JSON.stringify({noiseMode:'off',noiseSuppression:false,echoCancellation:false,autoGainControl:false}) }
  const previous = new Map()
  for (const [key,value] of Object.entries(prefs)) {
    previous.set('huixiang.'+key,localStorage.getItem('huixiang.'+key))
    localStorage.setItem('huixiang.'+key,value)
  }
  return () => {
    for (const [key,value] of previous) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key,value)
    }
  }
}

function snapshot() {
  const s = app?.state()
  const info = input?.getSettings()
  return {
    at:now(), fatal, ...counts, pair:current(), sequence, mutedAt, lastGate, lastSent, lastDecoded,
    released:probe.released,
    joined:s?.phase === 'connected' && !app.recovering, channel:s?.ownChannel,
    mic:!!app?.mic, muted:s?.inputMuted, outputMuted:s?.outputMuted, ptt:app?.ptt, mode:app?.mode,
    noise:info?.noiseSuppression, status:app?.status, processing:app?.processing,
    context:(calibration ?? player)?.state, time:(calibration ?? player)?.currentTime, gain:app?.player()?.master?.gain.value,
    talking:!!probe.lit, live:input?.readyState === 'live', capturing:!!tap,
    recovering:!!app?.recovering, events:events.splice(0),
  }
}

async function init(options) {
  if (config || location.hostname !== '127.0.0.1' || !isSecureContext || navigator.serviceWorker?.controller)
    throw Error('需要专用、未被接管的本地来源')
  config = options
  document.querySelector('#calibrate')?.remove()
  role = options.role
  lease = now() + 12000
  timer = setInterval(() => {
    if (!active()) stop('控制器失联或超时')
    else if (bound) checkBound()
  }, 500)
  window.addEventListener('pagehide', onHide, {once:true})
  if (!window.AudioEncoder || !window.AudioDecoder || !window.AudioWorkletNode) throw Error('音频能力不完整')
  const md = navigator.mediaDevices
  device = exactInput(await md.enumerateDevices(), role)
  if (config.remote && (localStorage.getItem('huixiang.accountLogin') || localStorage.getItem('huixiang.token')))
    throw Error('该来源已有账号或访问口令，拒绝占用')
  if (config.remote) restore = preferences()
  const stream = validate(await md.getUserMedia({ audio:{deviceId:{exact:device},channelCount:1,
    autoGainControl:false,noiseSuppression:false,echoCancellation:false} }))
  calibration = silentContext()
  await setupContext(calibration)
  observe(calibration.createMediaStreamSource(stream), calibration)
  const panel = document.createElement('pre')
  panel.id = 'hx-line'
  panel.style.cssText = 'position:fixed;top:24px;left:24px;padding:24px;background:#fff;color:#11253c;font:18px/1.8 sans-serif'
  panel.textContent = '回响 · 虚拟线路 '+role+'  /  '+(role==='A'?'B1':'B2')+'  /  48 kHz'
  document.body.append(panel)
  return snapshot()
}

async function command({op,value}) {
  if (op === 'init') return init(value)
  if (op === 'stop') {
    stop()
    const live = [...tracks].filter(t=>t.readyState==='live').length
    const open = [...contexts].filter(c=>c.state!=='closed').length
    return { stopped, live, open, recording, attached:!!tap, fatal }
  }
  requireActive()
  switch (op) {
    case 'heartbeat': lease = now() + 12000; return now()
    case 'snapshot': return snapshot()
    case 'ready': return !!app && !!app.state
    case 'begin':
      if (recording || (!calibration && !checkBound())) throw Error('不可开始取样')
      chunks = []
      audioStart = Math.floor((calibration ?? player).currentTime * 48000)
      recordStart = lastFrame = lastSent = lastDecoded = lastScheduled = null
      recording = true
      return snapshot()
    case 'end': {
      recording = false
      const snapshotEnd = snapshot()
      if (calibration) document.querySelector('#hx-line').textContent += '\n采样 '+(chunks.length*1920)+' 帧，静默输出 '+calibration.state
      const encoded = chunks.map(chunk => btoa(String.fromCharCode(...new Uint8Array(chunk.buffer))))
      chunks = []
      return { snapshotEnd, recordStart, encoded }
    }
    case 'calibrated':
      document.querySelector('#hx-line')?.remove()
      unplug()
      input.stop()
      await calibration.close()
      calibration = null
      if (config.remote) await import('/src/main.tsx')
      break
    case 'player':
      player = app.player()?.ctx
      if (!player || player.sinkId?.type !== 'none') throw Error('未连接静默播放器')
      await setupContext(player)
      break
    case 'arm': {
      const matched = current()
      if (!matched || matched.own !== value.own || matched.peer !== value.peer || matched.codec !== value.codec)
        throw Error('身份校验失败')
      bound = matched
      inRecovery = false
      sequence++
      note('arm',{sequence})
      break
    }
    case 'permit':
      if (value && !checkBound()) throw Error('禁止开麦')
      permitted = value
      break
    case 'mode': app.setMode(value); break
    case 'volume': app.volume(bound.peer, value); break
    case 'keepMuted': app.keepMuted(); break
    case 'fault': probe.modelUnavailable = value; break
    case 'noise':
      note('noise-request',{mode:value})
      await app.setNoise(value)
      lastSent = null
      break
    case 'auto': app.auto(value); break
    case 'suspend':
      inRecovery = true
      recording = false
      if (bound) app.player().forget(bound.peer)
      bound = null
      unplug()
      break
    case 'drop':
      if (!inRecovery) throw Error('请先暂停双端')
      app.drop()
      break
    default: throw Error('未知测试动作')
  }
}

if (typeof window !== 'undefined') window.__hxVoice = command
