// A dev-only instrumentation layer. No imports from the shipped app, no writes to its source.
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer, normalizePath } from 'vite'

const runtime = 'virtual:hx-probe'
const policy = 'virtual:hx-policy'
const hooks = {
  'App.tsx': [
    ['const connected =', (rn) => `
    hx.bind({
      state: () => gatewayState.stateRef.current, player: () => voice.playerRef.current,
      disconnect: () => {
        disconnect()
        gatewayState.gatewayRef.current?.close()
        gatewayState.gatewayRef.current = null
        voice.playerRef.current?.close()
        voice.playerRef.current = null
      },
      mic: micOn, mode: micMode, ptt: pttHeld, processing: micProcessing,
      setMode: setMicMode, talking: voiceTalking, recovering: recovery.active,
      volume: (id, v) => changeMemberVolume(findChannel(gatewayState.stateRef.current.tree, gatewayState.stateRef.current.ownChannel).clients.find(m=>m.id===id), v),
      keepMuted: () => recovery.mute(),
      drop: () => gatewayState.gatewayRef.current?.ws?.close(4001, 'controlled-test'),
      auto: enabled => { setAutoMicEnabled(enabled); setRestoreMicState(enabled) },
      status: ${rn ? 'micStatus' : 'null'},
      setNoise: mode => ${rn
        ? 'changeMicProcessing({...voice.micProcessingRef.current, noiseMode: mode})'
        : "changeMicProcessing('noiseSuppression', mode === 'native')"}
    })
    const connected =`],
  ],
  'hooks/useVoice.ts': [
    ['const toggleInput = useCallback(async () => {', 'const toggleInput = useCallback(async () => { if (micRef.current) hx.mute();'],
  ],
  'components/channel/ChannelItem.tsx': [
    ['className={`sh-chan${selected', 'data-channel-id={channel.id} className={`sh-chan${selected'],
  ],
  'gateway.ts': [
    ['this.accepting = true;', 'hx.connect(opts); this.accepting = true;'],
    ['this.handlers.onState?.(m as unknown as State);','hx.state(m); this.handlers.onState?.(m as unknown as State);'],
    ['this.ws.send(frame);','if (!hx.allow()) return; this.ws.send(frame); hx.sent(opus.length);'],
  ],
  'audio/context.ts': [['return new Ctor(init);','return hx.context(init);']],
  'audio/cues.ts': [['ctx = new Ctor();','ctx = hx.context();']],
  'audio/player.ts': [
    ['play(clientId: number, codec: number, opus: Uint8Array) {\n    if (this.closed) return;',
      'play(clientId: number, codec: number, opus: Uint8Array) {\n    if (this.closed || !hx.receive(clientId, opus.length)) return;'],
    ['gain.connect(this.master);','gain.connect(this.master); hx.gain(clientId, gain, this.ctx);'],
    ['const packet = p.pending.splice(index, 1)[0];','const packet = p.pending.splice(index, 1)[0]; hx.decoded(clientId);'],
    ['src.start(when);','src.start(when); hx.scheduled(clientId);'],
    ['p.softSince = plan.softSince;', 'p.softSince = plan.softSince; hx.skipped(clientId, plan.dropped);'],
    ['const previous = p.decoder;', 'const previous = p.decoder; hx.skipped(clientId, p.pending.length - retain.length);'],
    ['if (p.talkEpoch === frame.talkEpoch) this.onLevel?.(clientId, frame.peak);', 'hx.played(clientId); if (p.talkEpoch === frame.talkEpoch) this.onLevel?.(clientId, frame.peak);'],
  ],
  'audio/mic-input.ts': [
    ["options.deviceId ?? ''", 'hx.device()'],
    ['stream = await md.getUserMedia({ audio: constraints });',
      'stream = hx.validate(await md.getUserMedia({ audio: constraints }).catch(hx.unavailable));'],
  ],
  'audio/mic.ts': [
    ['...(deviceId ? { deviceId: { exact: deviceId } } : {}),', 'deviceId: { exact: hx.device() },'],
    ['this.stream = await navigator.mediaDevices.getUserMedia({', 'this.stream = hx.validate(await navigator.mediaDevices.getUserMedia({'],

    ['    });\n\n    const ctx = createAudioContext(', '    }).catch(hx.unavailable));\n\n    const ctx = createAudioContext('],
  ],
}

// Refuse to launch on source drift instead of quietly omitting a safety check.
export function instruments(root) {
  const rn = existsSync(join(root,'src/audio/mic-input.ts'))
  const transformed = new Map()
  for (const [key,entries] of Object.entries(hooks)) {
    if (!rn && key === 'audio/mic-input.ts') continue
    const file = normalizePath(resolve(root,'src',key))
    const original = readFileSync(file,'utf8')
    let text = original.replaceAll('\r\n','\n')
    if (rn && key === 'hooks/useVoice.ts') {
      const asset = 'rnnoiseAssetSpec(rnnoiseWasmUrl)'
      if (text.split(asset).length !== 2) throw Error('RNNoise 模型观察点不匹配')
      text = text.replace(asset,"rnnoiseAssetSpec(hx.modelUnavailable ? '/__missing.wasm' : rnnoiseWasmUrl)")
    }
    const changes = key === 'audio/mic.ts'
      ? [...(rn ? [] : entries), ['if (!this.transmitting) return;', 'hx.frame(this.transmitting); if (!this.transmitting) return;']]
      : entries
    for (const [anchor,change] of changes) {
      if (text.split(anchor).length !== 2) throw Error('测试观察点不匹配 ' + key + ' / ' + anchor)
      text = text.replace(anchor, typeof change === 'function' ? change(rn) : change)
    }
    transformed.set(file, {original, text: 'import {probe as hx} from "virtual:hx-probe";\n' + (key === 'App.tsx' ? 'import {findChannel} from "./protocol";\n' : '') + text})
  }
  return {rn,transformed}
}

export function plugin(root) {
  const {transformed} = instruments(root)
  const worklet = readFileSync(new URL('./probe-worklet.js',import.meta.url),'utf8')
  return {
    name:'local-voice-e2e', enforce:'pre', apply:'serve',
    resolveId(id) {
      if (id === runtime || id === policy) return '\0'+id
    },
    load(id) {
      if (id === '\0'+policy) return readFileSync(new URL('../policy.mjs',import.meta.url),'utf8')
      if (id === '\0'+runtime) return readFileSync(new URL('./runtime.mjs',import.meta.url),'utf8')
        .replace("'../policy.mjs'", "'virtual:hx-policy'")
    },
    transform(code,id) {
      const file = id.split('?')[0]
      const match = transformed.get(file)
      if (match) {
        if (match.original !== code) throw Error('待测源码已变化，请重新运行')
        return match.text
      }
      if (file.endsWith('/src/components/voice/MicTestPanel.tsx') || file.endsWith('/src/audio/devices.ts')) {
        // Never allow a settings preview to request a default microphone on the test origin.
        return code.replaceAll('md.getUserMedia(', '(() => Promise.reject(Error("测试页禁止试听")))(')
      }
    },
    transformIndexHtml: {
      order:'pre',
      handler(html) {
        const entry = '<script type="module" src="/src/main.tsx"></script>'
        if (!html.includes(entry)) throw Error('未知的应用入口')
        return html.replace(entry, '<button id="calibrate" style="position:fixed;z-index:9999">准备虚拟线路</button><script type="module">import "virtual:hx-probe"</script>')
      },
    },
    configureServer(server) {
      server.middlewares.use((req,res,next) => {
        if (req.url === '/__missing.wasm') {
          res.writeHead(404)
          res.end()
        } else if (req.url === '/__probe-worklet.js') {
          res.setHeader('Content-Type','text/javascript')
          res.end(worklet)
        } else next()
      })
    },
  }
}

export async function serve(root, port, rn, remote) {
  const target = 'http://127.0.0.1:8080'
  const proxy = remote ? Object.fromEntries(['/ws','/auth','/avatar','/files','/account','/server-banner'].map(path => [
    path, { target, ws:path === '/ws', changeOrigin:false, configure(proxy) {
      const strip = req => req.removeHeader('cookie')
      proxy.on('proxyReq', strip)
      proxy.on('proxyReqWs', strip)
      proxy.on('proxyRes', res => { delete res.headers['set-cookie'] })
    } },
  ])) : {}
  const server = await createServer({
    root, configFile:false, envFile:false, plugins:[plugin(root)], logLevel:'error',
    esbuild:{jsx:'automatic'}, cacheDir:'node_modules/.vite-voice-'+port,
    define:{__WEB_COMMIT__:JSON.stringify('local-voice'), 'import.meta.env.VITE_GATEWAY_ORIGIN':'""',
      'import.meta.env.VITE_DIRECT_SERVER':'""', 'import.meta.env.VITE_RNNOISE_ENABLED':JSON.stringify(String(rn))},
    server:{ host:'127.0.0.1', port, strictPort:true, hmr:false, watch:null, cors:false, proxy },
  })
  try { await server.listen(); return server }
  catch (error) { await server.close(); throw error }
}
