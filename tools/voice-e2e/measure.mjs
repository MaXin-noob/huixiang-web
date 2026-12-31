import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, constants } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readWav, writeWav, compareAudio } from './analysis/index.mjs'
import { roles, opposite } from './policy.mjs'
import { playWav } from './windows/index.mjs'
import { monitor } from './report/index.mjs'

export const qualitySamples = ['clean','soft','loud','fan','keys','fan-mix','keys-mix']
export function prepare({dir,samples,scenario}) {
  const list = ['A1','B1']
  if (['basic','duplex','recovery','soak','full'].includes(scenario)) list.push('A2','A3')
  if (['duplex','soak','full'].includes(scenario)) list.push('B2','B3')
  if (['quality','full'].includes(scenario)) list.push(...qualitySamples)
  const manifest = []
  const refs = {}
  mkdirSync(join(dir,'sources'))
  for (const name of list) {
    const file = join(dir,'sources',name+'.wav')
    copyFileSync(join(samples,name+'.wav'), file, constants.COPYFILE_EXCL)
    const data = readWav(file)
    if (data.length < 48000 || data.length > 240000) throw Error(name+' 必须为 1～5 秒')
    refs[name] = {file,data}
    let peak = 0, power = 0, first, last
    for (let i=0; i<data.length; i++) {
      const amplitude = Math.abs(data[i])
      peak = Math.max(peak,amplitude)
      power += amplitude**2
      if (amplitude > 0.01) { first ??= i; last = i }
    }
    if (!peak) throw Error(name+' 是空白样本')
    manifest.push({name,rate:48000,frames:data.length,peak,rms:Math.sqrt(power/data.length),
      first,last,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})
  }
  writeFileSync(join(dir,'sources','manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'})
  for (const [a,b] of [['A1','B1'],['A1','A2'],['A1','A3'],['A2','A3'],['B1','B2'],['B1','B3']]) {
    if (refs[b] && compareAudio(refs[a].data,refs[b].data).matched)
      throw Error(a+' 与 '+b+' 区分度不足，请换用节奏差异更大的样本')
  }
  return refs
}

export function requireEvidence(ok, message) {
  if (!ok) throw Error(message)
}

export function expect(ok, message) {
  if (!ok) throw Object.assign(Error(message),{failed:true})
}

export function latency(values) {
  const sorted = values.filter(Number.isFinite).sort((a,b)=>a-b)
  const n = sorted.length
  if (!n) return {n}
  const median = (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)])/2
  return n < 30 ? {n,median,values:sorted} : {n,median,p95:sorted[Math.ceil(n*0.95)-1]}
}

// Exclude player startup and the capture tail. Estimate arrival from speech in the same round.
export function noiseLevel(track, delayMs, length) {
  requireEvidence(Number.isFinite(delayMs) && delayMs>=0 && track.rtt<=40,'缺少可靠的噪声区间时间基准')
  const first = Math.round((track.playOffsetMs+delayMs)*48)
  const margin = Math.floor(length/10)
  const from = first+margin, to = first+length-margin
  requireEvidence(Number.isSafeInteger(first) && from>=0 && to<=track.samples.length && to>from,'纯噪声区间不完整')
  let power=0
  for (let i=from;i<to;i++) power+=track.samples[i]**2
  return {from,to,level:power===0?null:10*Math.log10(power/(to-from))}
}

function pcm(encoded) {
  requireEvidence(encoded.length && encoded.length <= 750, '缺少有效渲染采样')
  const data = new Float32Array(encoded.length * 1920)
  encoded.forEach((chunk,index) => {
    const buffer = Buffer.from(chunk,'base64')
    requireEvidence(buffer.length === 3840,'渲染块长度异常')
    for (let i=0;i<1920;i++) data[index*1920+i] = buffer.readInt16LE(2*i)/32768
  })
  return data
}

export function recorder({dir}, session, report, abort, refs, play = playWav) {
  const {send,both,log,clocks} = session
  const {signal} = abort
  const latencies = new Map()
  let count = 0
  const sleep = ms => delay(ms,undefined,{signal})

  async function segment(label,sources,{local=false,mid,during,quiet=0,listeners,stagger=0}={}) {
    signal.throwIfAborted()
    if ((await monitor(dir)).freeBytes < 128*1024*1024) throw Error('证据盘可用空间不足 128 MiB')
    const key = String(++count).padStart(5,'0')+'-'+label
    const before = {}, after = {}, played = {}, recordings = {}
    await both(async r => { before[r] = log(r,await send(r,'begin')) })
    const playOne = async ([r,name],index) => {
      if (index && stagger) await sleep(stagger)
      const {data,file} = refs[name]
      let action
      played[r] = await play(r,file,{signal,onStart(startedAt) {
        report.event({type:'play',key,r,name,startedAt,mono:performance.now()})
        if (mid && !index) {
          action = sleep(Math.max(0,startedAt + data.length/96 - Date.now()))
            .then(mid).then(() => Date.now()).catch(error => { abort.abort(error) })
        }
      }})
      if (mid && !index) {
        const applied = await action
        signal.throwIfAborted()
        requireEvidence(applied && applied < played[r].endedAt,'未能在播放结束前执行操作')
        played[r].applied = applied
      }
    }
    try {
      await Promise.all(Object.entries(sources).map(playOne))
      if (during) {
        await sleep(quiet/2)
        await during()
        await sleep(quiet/2)
      } else await sleep(quiet || 1000)
    } catch (error) {
      abort.abort(error)
      throw error
    }
    await both(async r => {
      const {snapshotEnd,recordStart,encoded} = await send(r,'end')
      after[r] = log(r,snapshotEnd)
      recordings[r] = {recordStart,encoded}
    })
    report.event({type:'window',key,before,after,sources,played,mono:performance.now()})
    if (played.A && played.B) requireEvidence(
      Math.min(played.A.endedAt,played.B.endedAt)-Math.max(played.A.startedAt,played.B.startedAt) > 300,
      '两路实际播放重叠不足 300 ms')
    const delta = (r,field) => after[r][field] - before[r][field]
    const tracks = {}
    for (const r of listeners ?? (local ? roles : Object.keys(sources).map(opposite))) {
      const sender = local ? r : opposite(r)
      const sample = sources[sender]
      const ref = refs[sample ?? r+'1'].data
      const {recordStart,encoded} = recordings[r]
      requireEvidence(after[r].context === 'running' && after[r].time > before[r].time &&
        recordStart != null && before[r].sequence === after[r].sequence,'录音上下文、时钟或会话异常 '+r)
      if (!local) requireEvidence(!after[r].outputMuted && after[r].gain > 0,'主输出已静音')
      const samples = pcm(encoded)
      const file = 'audio/' + (local ? 'line-'+r : r+'-from-'+sender) + '/' + key + '.wav'
      const result = compareAudio(ref,samples)
      const other = sources[opposite(sender)]
      const wrong = other && compareAudio(refs[other].data,samples)
      const clock = clocks[r]
      const delayMs = result.matched && !result.ambiguous && played[sender] && clock.rtt <= 40
        ? recordStart + clock.offset + result.offsetMs - played[sender].startedAt : null
      const playOffsetMs = played[sender] ? played[sender].startedAt - recordStart - clock.offset : null
      const row = {key,r,sender,sample,recordStart,delayMs,rtt:clock.rtt,playOffsetMs,
        frames:delta(sender,'frames'),gate:delta(sender,'gate'),sent:delta(sender,'sent'),
        suppressed:delta(sender,'suppressed'),received:delta(r,'received'),decoded:delta(r,'decoded'),
        scheduled:delta(r,'scheduled'),played:delta(r,'played'),skipped:delta(r,'skipped'),
        lamp:delta(r,'lamp'),wrong:wrong?.matched ?? false,rendered:samples.length,...result}
      report.metric(row)
      if (wrong?.matched) expect(false,'检测到其他线路的样本 '+r)
      if (local && !sample) expect(result.reason === 'received_silence' && samples.every(v=>Math.abs(v)<0.002),
        '非目标线路存在声音 '+r)
      if (local && sample) requireEvidence(result.matched && !result.ambiguous,'本地信号不明确 '+sample)
      if (delayMs >= 0 && delayMs != null && !mid) {
        const group = (local?'local':after[sender].status?.effectiveMode ?? String(after[sender].noise))+'-'+sender
        if (!latencies.has(group)) latencies.set(group,[])
        latencies.get(group).push(delayMs)
      }
      writeWav(join(dir,file),samples)
      tracks[r] = {...row,file,samples}
    }
    return {key,tracks,before,after,played,delta}
  }

  function summarize() {
    for (const [group,values] of latencies) report.metric({group,...latency(values)})
  }
  return {segment,summarize}
}

export function audible(window, r, {lamp=true, clean=true}={}) {
  const t = window.tracks[r]
  expect(t.sent && t.received && t.decoded,'发送、接收或解码缺失 '+r)
  requireEvidence(t.matched && !t.ambiguous,'指定语句匹配不确定，需复听 '+t.file)
  if (lamp) expect(t.lamp || window.before[r].talking, '未检测到发言提示 '+r)
  if (clean) requireEvidence(!t.truncatedHead && !t.truncatedTail && !t.gaps.length,
    '疑似断音或首尾缺失，需复听 '+t.file)
}

export function silent(window,r) {
  const t = window.tracks[r]
  expect(!t.sent && !t.matched, '闭麦或松键后仍发送或匹配到新句 '+r)
  requireEvidence(!t.suppressed && t.reason === 'received_silence', '观察到被阻止的提交或残音，请复听 '+t.file)
}
