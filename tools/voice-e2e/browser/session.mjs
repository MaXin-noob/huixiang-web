import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { roles, HOST, validatePair } from '../policy.mjs'
import { login, join as enter, toggleMic, screenshot, ptt } from './ui.mjs'

export function createSession(options, pages, report, abort) {
  const { dir, channelId, names } = options
  const { signal } = abort
  const both = fn => Promise.all(roles.map(fn))
  const initialized = new Set()
  const clocks = {}
  let heartbeat
  let busy = false

  function send(role, op, value) {
    if (op !== 'stop') signal.throwIfAborted()
    return pages[role].evaluate(arg => window.__hxVoice(arg), { op, value })
  }

  function log(role,s) {
    if (s.fatal) throw Error(s.fatal)
    for (const entry of s.events) report.event({role,...entry})
    delete s.events
    return s
  }

  async function state(role) {
    return log(role,await send(role,'snapshot'))
  }

  async function wait(role, predicate, message, timeout = 12000) {
    const until = performance.now() + timeout
    do {
      const s = await state(role)
      if (predicate(s)) return s
      await delay(100, undefined, { signal })
    } while (performance.now() < until)
    throw Error(role + ' ' + message)
  }

  async function sync() {
    await both(async role => {
      let best
      for (let i=0; i<5; i++) {
        const t = Date.now()
        const browser = await send(role,'heartbeat')
        const elapsed = Date.now()-t
        if (!best || elapsed < best.rtt) best = { rtt:elapsed, offset:t + elapsed/2 - browser }
      }
      clocks[role] = best
      report.event({type:'clock',role,...best})
    })
  }

  async function init() {
    heartbeat = setInterval(async () => {
      if (busy || signal.aborted) return
      busy = true
      try {
        await Promise.all([...initialized].map(role => send(role,'heartbeat')))
      } catch { abort.abort(Error('测试页失联')) }
      finally { busy = false }
    },2000)
    for (const [i,role] of roles.entries()) {
      const page = pages[role]
      const origin = 'http://127.0.0.1:' + options.ports[i]
      await page.goto(origin + '/')
      if (new URL(await page.url()).origin !== origin) throw Error('测试来源发生跳转')
      await page.snapshot()
      await page.waitForFunction(() => typeof window.__hxVoice === 'function', undefined, {timeout:15000})
      const {targetInfo} = await page.cdp('Target.getTargetInfo')
      if (!targetInfo.browserContextId) throw Error('无法确认本轮浏览器上下文')
      await page.cdp('Browser.setPermission', {
        permission:{name:'microphone'}, setting:'granted', origin, browserContextId:targetInfo.browserContextId,
      })
      await page.snapshot()
      await page.click('css:#calibrate')
      initialized.add(role)
      log(role,await send(role,'init',{role,names,channelId,remote:options.remote,deadline:options.deadline}))
    }
    await sync()
  }

  async function arm() {
    const [a,b] = await both(role => wait(role, s => s.joined && s.pair, '未能确认双人隔离频道',25000))
    validatePair(a,b)
    await both(role => send(role,'arm',role === 'A' ? a.pair : b.pair))
    await sync()
  }

  async function connect() {
    await both(role => send(role,'calibrated'))
    if (!options.remote) return
    const ready = await both(async role => {
      await pages[role].waitForSelector('css:.login-agree', { state:'visible', timeout:25000 })
      return pages[role].evaluate(() => !!document.querySelector('.login-agree input:checked'))
    })
    if (!ready.every(Boolean)) throw Error('请先在两页人工阅读并决定是否同意登录协议')
    await both(async role => {
      const page = pages[role]
      await page.snapshot()
      await login(page,{nick:names[role],host:HOST})
      const s = await wait(role, v => v.joined, '游客进服失败',30000)
      if (s.mic || !s.muted) throw Error('进服时未闭麦')
      await send(role,'player')
      if (s.channel !== channelId) {
        await page.snapshot()
        await enter(page, channelId)
      }
    })
    await arm()
    for (const s of await both(state)) {
      if (!s.muted || s.mic || s.live || s.sent) throw Error('隔离频道尚未确认双闭麦')
    }
  }

  async function mic(role,on) {
    const before = await state(role)
    if (before.mic !== on) {
      if (on) await send(role,'permit',true)
      await pages[role].snapshot()
      await toggleMic(pages[role])
    }
    const s = await wait(role, v => v.mic === on && v.muted === !on && v.live === on, '开闭麦状态未确认')
    if (!on) await send(role,'permit',false)
    report.event({type:'mic',role,on,...s})
    return s
  }

  async function press(role,down) {
    await ptt(pages[role],down)
    await wait(role,s => s.ptt === down,'PTT 状态异常')
  }

  async function capture(name) {
    mkdirSync(join(dir,'screenshots'),{recursive:true})
    return both(async role => {
      const file = 'screenshots/' + name + '-' + role + '.png'
      await screenshot(pages[role],join(dir,file))
      return file
    })
  }

  async function stop() {
    clearInterval(heartbeat)
    const closed = await Promise.allSettled([...initialized].map(async role => {
      const result = await send(role,'stop')
      report.event({type:'cleanup',role,...result})
      if (!result.stopped || result.live || result.open || result.attached || result.recording || result.fatal)
        throw Error('会话异常或资源未释放')
    }))
    if (closed.some(r => r.status === 'rejected')) throw Error('未能确认两个页面完全退出')
  }
  return { init, connect, stop, both, send, wait, state, mic, press, capture, arm, log, clocks, sync }
}
