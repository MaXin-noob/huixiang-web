import { setTimeout as delay } from 'node:timers/promises'
import { compareAudio } from './analysis/index.mjs'
import { monitor } from './report/index.mjs'
import { roles } from './policy.mjs'
import { recorder, audible, silent, expect, requireEvidence, qualitySamples, noiseLevel } from './measure.mjs'

const groups = { local:[1,2,3], basic:[8,9,10,11,12,13], quality:[16,17,18], duplex:[19,20],
  recovery:[21,22], soak:[25] }

export function casesFor(scenario) {
  const ids = new Set(groups.local)
  if (scenario !== 'local') ids.add(6)
  for (const [group,numbers] of Object.entries(groups))
    if (scenario === 'full' || group === scenario) for (const n of numbers) ids.add(n)
  return ids
}

export async function runSuite(options,session,report,abort,refs,play) {
  const {scenario,rn,dir,minutes} = options
  const {signal} = abort
  const {init,connect,send,both,state,wait,mic,press,arm,sync,capture} = session
  const {segment,summarize} = recorder(options,session,report,abort,refs,play)
  const selected = casesFor(scenario)
  const id = n => 'S'+String(n).padStart(2,'0')
  for (let n=1;n<=28;n++) {
    const requested = selected.has(n)
    report.result({id:id(n),status:requested?'unverified':'skipped',
      reason:requested?'前置条件未完成或已中止':'本轮未选，故障注入和离线验证另计'})
  }

  let evidence
  async function step(n,description,fn) {
    if (!selected.has(n)) return
    signal.throwIfAborted()
    evidence = ['events.jsonl','sources/manifest.json']
    report.event({type:'start',case:id(n),description,mono:performance.now()})
    try {
      await fn()
      signal.throwIfAborted()
      report.result({id:id(n),status:'pass',reason:description,evidence:[...new Set(evidence)]})
    } catch (error) {
      if (!signal.aborted && n >= 6 && error.failed) {
        try { await shot('failed-'+id(n)) } catch { /* keep the original finding */ }
      }
      report.result({id:id(n),status:error.failed?'fail':'unverified',
        reason:signal.reason?.message ?? error.message,evidence:[...new Set(evidence)]})
      throw error
    }
  }
  async function shot(label) { evidence.push(...await capture(label)) }
  async function record(label,sources,params) {
    const window = await segment(label,sources,params)
    evidence.push('metrics.csv')
    for (const track of Object.values(window.tracks)) {
      evidence.push(track.file)
      if (track.sample) evidence.push('sources/'+track.sample+'.wav')
    }
    return window
  }
  async function say(label,name) {
    const window = await record(label,{A:name})
    audible(window,'B')
    expect(!window.delta('B','sent') && !window.delta('A','received'),'单向场景出现反向语音')
    return window
  }
  async function setMode(mode) {
    await send('A','mode',mode)
    await wait('A',s=>s.mode===mode,'说话方式未更新')
  }
  async function basic() {
    await step(8,'A 常开，B 闭麦，确认第一句与发言提示',async()=>{
      await setMode('open')
      await mic('A',true)
      await shot('open')
      await say('first','A1')
      await record('pause',{}, {quiet:2000,listeners:['B']})
    })
    await step(9,'播放中途闭麦，第二句无新提交或对端声音',async()=>{
      const guide = await record('guide',{A:'A1'},{mid:()=>mic('A',false)})
      const a = guide.after.A
      requireEvidence(a.mutedAt && a.mutedAt.at >= guide.before.A.at && guide.delta('A','sent')>0,'缺少闭麦时间或先行语音')
      expect(a.mutedAt.sent===a.sent,'闭麦确认后发生新提交')
      requireEvidence(a.mutedAt.suppressed===a.suppressed,'发生被观察器拦截的迟到帧')
      silent(await record('muted',{A:'A2'}),'B')
      await shot('muted')
    })
    await step(10,'原频道重新开麦，只收到第三句',async()=>{
      await mic('A',true)
      const {tracks:{B}} = await say('reopen','A3')
      for (const old of ['A1','A2']) expect(!compareAudio(refs[old].data,B.samples).matched,'重开后匹配到旧句')
    })
    await step(11,'自动门限在人声、停顿及再次发言时开合',async()=>{
      await setMode('auto')
      await say('vad-first','A1')
      await wait('A',s=>!s.lastGate,'自动发言未停止')
      const gap = await record('vad-quiet',{}, {quiet:2000,listeners:['B']})
      expect(!gap.delta('A','sent') && !gap.after.B.talking && gap.delta('A','frames')>0,'停顿时门限、采集或发言灯异常')
      await say('vad-next','A3')
    })
    await step(12,'PTT 按下、句中释放、保持松键、再次按下',async()=>{
      await setMode('ptt')
      await press('A',true)
      try {
        await say('held','A1')
        const release = await record('release',{A:'A1'},{mid:()=>press('A',false)})
        requireEvidence(release.delta('A','sent')>0 && release.after.A.released,'无法证明按键释放')
        expect(release.after.A.sent===release.after.A.released.sent,'松键后仍有语音提交')
        silent(await record('ptt-off',{A:'A2'}),'B')
        await press('A',true)
        await say('held-again','A3')
      } finally { if (!signal.aborted) await press('A',false) }
    })
    await step(13,'个人音量归零后仍可解码，恢复后播放新句',async()=>{
      await setMode('open')
      await send('B','volume',0)
      const {tracks:{B}} = await record('zero-gain',{A:'A1'})
      expect(B.received && B.decoded && B.lamp && B.reason==='received_silence','个人音量与解码或播放结果不一致')
      await send('B','volume',1)
      await say('restored','A3')
      await mic('A',false)
    })
  }

  async function noise(mode) {
    await send('A','noise',mode)
    const s = await wait('A',v=>v.live && (rn ? v.status?.preferredMode===mode &&
      ['active','fallback'].includes(v.status.phase) : v.processing.noiseSuppression===(mode==='native')),
      '降噪未稳定',20000)
    report.event({type:'noise',mode,...s})
    requireEvidence((!rn || s.status.effectiveMode===mode) && s.noise===(mode==='native'),
      '实际降噪或轨道报告不符，排除该组 '+mode)
  }
  async function quality() {
    if (!rn) {
      for (const n of groups.quality) report.result({id:id(n),status:'unverified',reason:'待测工作树不含 RNNoise'})
      return
    }
    await step(17,'首次模型不可用时回退到已确认的浏览器降噪',async()=>{
      await setMode('open')
      await send('A','fault',true)
      await send('A','noise','rnnoise')
      await mic('A',true)
      const s = await wait('A',v=>v.status?.phase==='fallback','未观察到模型不可用回退')
      report.event({type:'model-fallback',...s})
      expect(s.noise===true && s.status.effectiveMode==='native' && !!s.status.reason,'实际模式或回退原因异常')
      await shot('fallback')
      await mic('A',false)
      await send('A','fault',false)
      await send('A','noise','off')
    })
    await step(16,'关闭、浏览器、AI 三组各三轮，报告远端差异',async()=>{
      await mic('A',true)
      for (let round=1;round<=3;round++) {
        const base = {}
        for (const mode of ['off','native','rnnoise']) {
          await noise(mode)
          await sync()
          let speechDelay
          if (round===1) await shot('quality-'+mode)
          for (const sample of qualitySamples) {
            const window = await record([mode,round,sample].join('-'),{A:sample})
            const {tracks:{B},after:{A}} = window
            requireEvidence(A.status?.effectiveMode===mode && A.noise===(mode==='native'),'录音期间模式变化')
            const pure = ['fan','keys'].includes(sample)
            if (!pure) audible(window,'B',{lamp:false,clean:false})
            else requireEvidence(B.sent && B.decoded,'纯噪声区间无有效解码')
            if (sample==='clean') speechDelay=B.delayMs
            const interval = pure ? noiseLevel(B,speechDelay,refs[sample].data.length) : null
            const level = pure ? interval.level : B.quality.receivedRmsDb
            if (mode==='off') base[sample]=level
            const change = level==null || base[sample]==null ? null : level-base[sample]
            report.metric({measurement:'remote',mode,round,sample,level,zero:level==null,interval,
              attenuationDb:pure && change!=null?-change:null,loudnessChangeDb:pure?null:change})
          }
        }
      }
    })
    await step(18,'同句有声段与停顿中切换降噪，保留切换轨迹',async()=>{
      for (const mode of ['native','off']) {
        const w = await record('switch-'+mode,{A:'clean'},{mid:()=>noise(mode)})
        requireEvidence(w.tracks.B.decoded && w.tracks.B.matched,'切换片段需复听')
        const next = mode==='native'?'rnnoise':'native'
        await record('silence-'+mode,{}, {quiet:2000,listeners:['B'],during:()=>noise(next)})
        await say('after-'+mode,'clean')
      }
      await mic('A',false)
      await send('A','noise','off')
    })
  }

  async function duplex() {
    await step(19,'轮流、交叠和交换先后顺序，双轨均匹配对方',async()=>{
      await setMode('open')
      await mic('A',true)
      await say('only-a','A1')
      await mic('A',false)
      await mic('B',true)
      audible(await record('only-b',{B:'B1'}),'A')
      await mic('A',true)
      for (const sources of [{A:'A2',B:'B2'},{B:'B3',A:'A3'}]) {
        const w = await record('overlap',sources,{stagger:250})
        const [first,second]=Object.keys(sources)
        requireEvidence(w.played[first].startedAt<w.played[second].startedAt,'实际先后次序不符')
        for (const r of roles) audible(w,r)
      }
      await shot('duplex')
    })
    await step(20,'单侧闭麦，另一方向保持可听',async()=>{
      for (const [r,other] of [['A','B'],['B','A']]) {
        await mic(r,false)
        const w = await record('muted-'+r,{A:'A1',B:'B1'})
        silent(w,other)
        audible(w,r)
        await mic(r,true)
      }
      await both(r=>mic(r,false))
    })
  }

  async function reconnect(kind) {
    const resume = kind==='resume'
    await send('A','auto',kind!=='disabled')
    await mic('A',true)
    await say(kind+'-before','A1')
    if (kind==='closed') await mic('A',false)
    const initial = await state('B')
    const start = performance.now()
    await both(r=>send(r,'suspend'))
    await send('A','drop')
    await wait('A',v=>v.recovering,'未进入恢复流程')
    if (kind==='keep-muted') await send('A','keepMuted')
    await wait('A',v=>v.joined && v.pair,'未能回到原频道',59000)
    await send('A','player')
    await arm()
    const b = await state('B')
    expect(b.pair.own===initial.pair.own && b.connections===initial.connections && !b.mic,'B 端意外重连或开麦')
    const elapsed = performance.now()-start
    report.event({type:'reconnected',kind,elapsed})
    if (resume) {
      requireEvidence(elapsed<=60000,'恢复耗时超过 60 秒')
      await wait('A',v=>v.mic && v.live && !v.muted,'未恢复麦克风')
    } else {
      const w = await record(kind+'-blocked',{A:'A2'},{listeners:[]})
      expect(!w.delta('A','sent') && !w.delta('B','received') && w.after.A.muted && !w.after.A.live,
        '不应自动恢复时发生开麦或传输')
      await mic('A',true)
    }
    await shot('recovery-'+kind)
    await say(kind+'-after','A3')
    await mic('A',false)
    await send('A','auto',false)
  }
  async function soak() {
    await step(25,'指定时长内循环双向样本，记录资源和时钟',async()=>{
      await both(r=>mic(r,true))
      const start = performance.now()
      const duration = minutes*60000
      const timeout = setTimeout(()=>abort.abort(Error('长测已达时限')),duration+2000)
      let next = 0, n=0
      try {
        while (performance.now()-start < duration-15000) {
          const elapsed=performance.now()-start
          if (elapsed>=next) {
            await sync()
            report.metric({elapsed,...await monitor(dir)})
            next = elapsed+60000
          }
          const k = n++%3+1
          const w = await record('loop-'+n,{A:'A'+k,B:'B'+k})
          for (const r of roles) audible(w,r)
        }
        await delay(Math.max(0,duration-(performance.now()-start)),undefined,{signal})
        await both(r=>mic(r,false))
        report.metric({duration,elapsed:performance.now()-start,n,...await monitor(dir)})
        requireEvidence(n>0,'无有效长测片段')
      } finally { clearTimeout(timeout) }
    })
  }

  try {
    await step(1,'显式入口，校准期间未进入应用连接逻辑',async()=>{
      await init()
      for (const s of await both(state)) requireEvidence(!s.joined && !s.connections,'校准前已连接')
    })
    await step(2,'两页锁定虚拟线路，静默上下文和时钟正常',async()=>{
      await record('silence',{}, {local:true,quiet:1500})
    })
    await step(3,'仅甲、仅乙、两路同时播放，未发现串音',async()=>{
      for (const sources of [{A:'A1'},{B:'B1'},{A:'A1',B:'B1'}]) await record('calibration',sources,{local:true})
      await shot('calibration')
      if (!options.remote) await connect()
    })
    await step(6,'本轮两名游客在指定频道互认且闭麦',async()=>{
      await connect()
      await shot('joined')
    })
    if (selected.has(8)) await basic()
    if (selected.has(16)) await quality()
    if (selected.has(19)) await duplex()
    await step(21,'A 短时中断并自动恢复，B 持续在线',()=>reconnect('resume'))
    await step(22,'断线前已闭麦、保持闭麦、关闭恢复偏好',async()=>{
      for (const kind of ['closed','keep-muted','disabled']) await reconnect(kind)
    })
    if (selected.has(25)) await soak()
    await sync()
  } finally { summarize() }
}
