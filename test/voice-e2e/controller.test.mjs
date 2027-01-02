import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import vm from 'node:vm'
import { transformWithEsbuild } from 'vite'
import { checkTarget, exactInput, HOST, PORT, makeNames, pair, validatePair, parseArgs } from '../../tools/voice-e2e/policy.mjs'
import { instruments, plugin } from '../../tools/voice-e2e/browser/server.mjs'
import { latency, audible, silent, recorder, noiseLevel } from '../../tools/voice-e2e/measure.mjs'
import { casesFor } from '../../tools/voice-e2e/scenarios.mjs'
import { createSession } from '../../tools/voice-e2e/browser/session.mjs'
import { createReport, verifyReport } from '../../tools/voice-e2e/report/index.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const args = ['--allow-virtual-mic','--samples=offline']
const remote = [...args,'--channel=42','--send-test-audio']
const names = makeNames('basic','abc123')
const config = {names,channelId:42,remote:true,role:'A',deadline:90000}
const opts = {host:HOST,port:PORT,nickname:names.A,guest:true}
const clients = [names.A,names.B].map((nickname,i)=>({id:i+1,nickname,talkPower:1}))
const room = {id:42,codec:4,neededTalkPower:1,clients}
const state = {phase:'connected',address:HOST,ownId:1,ownChannel:42,tree:[{id:23,children:[room]}]}
const line = (role,deviceId=role)=>({kind:'audioinput',label:'Voicemeeter Out B'+(role==='A'?1:2),deviceId})

test('S01/S05 未指定场景、虚拟麦和远端授权时均阻断，local 不允许升级',()=>{
  for (const argv of [[],['basic',...args],['basic',...args,'--channel=42'],['local',...remote],
    ['full','--samples=xx','--channel=42','--send-test-audio'],['basic',...remote,'--host=other'],
    ['basic',...remote,'--channel=8'],['soak',...remote,'--minutes=0'],['soak',...remote,'--minutes=1e2'],
    ['local','--samples=test','--allow-virtual-mic=false']]) assert.throws(()=>parseArgs(argv))
  assert.equal(parseArgs(['local',...args]).remote,false)
  assert.equal(parseArgs(['basic',...remote]).channelId,42)
  assert.deepEqual([...casesFor('local')],[1,2,3])
  assert.ok(!casesFor('basic').has(25))
  assert.ok(casesFor('full').has(25))
})

test('S05 主机、端口和游客身份必须全匹配，每轮昵称不同',()=>{
  checkTarget(opts,names.A)
  for (const change of [{guest:false},{host:HOST+'.invalid'},{port:9999},{cloudIdentityId:'x'},
    {nickname:names.B},{password:'x'}]) assert.throws(()=>checkTarget({...opts,...change},names.A))
  assert.notEqual(makeNames('basic','2345').A,names.A)
  assert.match(names.B,/乙abc123功能测试$/)
})

test('S02/S04 线路只绑定唯一虚拟设备，不接受实体、默认别名、重复和失效设备',()=>{
  const mics=[line('A'),line('B'),line('A','default')]
  assert.equal(exactInput(mics,'A'),'A')
  assert.equal(exactInput(mics,'B'),'B')
  const modernB={...line('B'),label:'Voicemeeter Out B2 (VB-Audio Voicemeeter VAIO)'}
  assert.equal(exactInput([line('A'),modernB],'B'),'B')
  assert.throws(()=>exactInput([modernB,{...modernB,deviceId:'other'}],'B'))
  assert.throws(()=>exactInput([{...modernB,label:'Voicemeeter Out B3 (VB-Audio Voicemeeter VAIO)'}],'B'))
  assert.throws(()=>exactInput([{...modernB,deviceId:'default'}],'B'))
  for (const list of [[],[line('B')],[line('A','default')],[line('A','')],[line('A'),line('A','copy')],
    [{...line('A'),label:'麦克风 (Realtek)'}],[{...line('A'),kind:'audiooutput'}]])
    assert.throws(()=>exactInput(list,'A'))
})

test('S06/S07/S24 校验频道、权限和互认关系，拒绝迟到旧 ID 和第三人',()=>{
  const a = pair(state,config,'A')
  const b = pair({...state,ownId:2},config,'B')
  validatePair({pair:a},{pair:b})
  for (const bad of [{ownChannel:3},{ownId:77},{address:'example.org'},{phase:'idle'},
    {tree:[{...room,neededTalkPower:9}]},{tree:[{...room,clients:[...clients,{id:3}]}]}])
    assert.equal(pair({...state,...bad},config,'A'),null)
  assert.throws(()=>validatePair({pair:a},{pair:{...b,own:3}}))
  assert.throws(()=>validatePair({pair:a},{pair:a}))
})

test('S23 使用产品恢复函数验证 60 秒边界',async()=>{
  const {code} = await transformWithEsbuild(readFileSync(join(root,'src/recovery.ts'),'utf8'),'recovery.ts',{format:'esm'})
  const {mayResumeMic,Recovery} = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  const recovery=new Recovery()
  let since
  recovery.hooks={channel:()=>room, gateway:()=>({}),enabled:()=>true,render(){},resume:(_,v)=>{since=v}}
  Object.assign(recovery,{confirmed:state, start:Date.now(),deadline:Date.now()+300000,
    stage:'server',active:true,mic:true})
  recovery.snapshot({...state,recovery:0,ownChannel:99,joinError:'拒绝进入原频道'})
  assert.equal(since,null)
  assert.deepEqual([59000,60000,60001,-1].map(elapsed=>mayResumeMic(1,1+elapsed)),[true,true,false,false])
})

test('S28 仅专用开发环境加载探针，检查采集、静音、接收和发包的转换后代码',async()=>{
  const {transformed,rn} = instruments(root)
  const p = plugin(root)
  assert.equal(p.apply,'serve')
  const index = readFileSync(join(root,'index.html'),'utf8')
  assert.doesNotMatch(index,/hx-probe|calibrate/)
  assert.match(p.transformIndexHtml.handler(index),/virtual:hx-probe/)
  const code = {}
  for (const [file,{original,text}] of transformed) {
    assert.throws(()=>p.transform(original+' ',file))
    assert.equal(p.transform(original,file),text)
    const result = await transformWithEsbuild(text,file,{jsx:'automatic'})
    code[file.split('/').at(-1)]=result.code
  }
  const input = code[rn?'mic-input.ts':'mic.ts']
  assert.match(input,/hx\.validate/)
  assert.match(input,/hx\.device\(\)/)
  assert.match(input,/catch\(hx\.unavailable\)/)
  assert.match(code['gateway.ts'],/hx\.allow\(\)/)
  assert.match(code['gateway.ts'],/hx\.connect\(opts\)/)
  assert.match(code['ChannelItem.tsx'],/data-channel-id/)
  assert.match(code['player.ts'],/hx\.gain/)
  for (const method of ['receive','decoded','scheduled','played','skipped']) assert.ok(code['player.ts'].includes('hx.'+method+'('))
  assert.match(code['context.ts'],/hx\.context/)
  const normal = JSON.parse(readFileSync(join(root,'package.json'),'utf8')).scripts
  for (const cmd of ['dev','build','lint','test:voice:offline']) assert.doesNotMatch(normal[cmd],/voice-e2e\/run|voice:e2e/)
})

test('S08/S09 不能以解码帧代替播放，闭麦泄漏和未采到证据分开处理',()=>{
  const B = {sent:4,received:3,decoded:2,lamp:1,matched:true,gaps:[]}
  const w = {tracks:{B},before:{B:{}}}
  audible(w,'B')
  assert.throws(()=>silent(w,'B'),e=>e.failed)
  B.matched=false
  assert.throws(()=>audible(w,'B'),e=>!e.failed)
  B.sent=0
  assert.throws(()=>silent(w,'B'),e=>!e.failed)
  B.reason='received_silence'
  silent(w,'B')
})

test('时延按组汇总，样本少于 30 不报 P95',()=>{
  assert.deepEqual(latency([null,1,NaN,3]),{n:2,median:2,values:[1,3]})
  assert.equal(latency(Array.from({length:30},(_,i)=>i+1)).p95,29)
})

test('S16 纯噪声窗口排除播放器启动、尾部和时钟不确定性',()=>{
  const track={samples:new Float32Array(96000),playOffsetMs:400,rtt:10}
  track.samples.fill(.5,24000,72000)
  const {level}=noiseLevel(track,100,48000)
  assert.ok(Math.abs(level+6.0206)<0.001)
  assert.throws(()=>noiseLevel(track,null,48000))
  assert.throws(()=>noiseLevel({...track,rtt:90},100,48000))
})

test('S26 中止后仍会清理两个已经登记的测试页',async()=>{
  const ctrl = new AbortController()
  const closed=[]
  function page(role,i) {
    return {
      goto:async()=>{},url:()=> 'http://127.0.0.1:'+(45174+i),
      waitForFunction:async()=>{},snapshot:async()=>{},click:async()=>{},
      cdp:async()=>({targetInfo:{browserContextId:'isolated'}}),
      evaluate:async(_,req)=>{
        if (req.op==='stop') {closed.push(role);return {stopped:true}}
        if (req.op==='init') return {events:[]}
        if (req.op==='heartbeat') return Date.now()
        throw Error(req.op)
      },
    }
  }
  const s=createSession({ports:[45174,45175]}, {A:page('A',0),B:page('B',1)},{event(){}},ctrl)
  try {await s.init();ctrl.abort();assert.throws(()=>s.send('A','permit',true))}
  finally {await s.stop()}
  assert.deepEqual(closed,['A','B'])
})

test('S03/S26/S27 离线拼接静默块，校验报告并拒绝空录音',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'hx-controller-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const report=createReport(dir,{runId:'offline'})
  const refs={A1:{data:new Float32Array(48000).fill(.12)},B1:{data:new Float32Array(48000).fill(.18)}}
  const clock={offset:0,rtt:4}
  let encoded=[Buffer.alloc(3840).toString('base64')]
  const mock={clocks:{A:clock,B:clock},both:fn=>Promise.all(['A','B'].map(fn)),log:(_,s)=>s,
    send:async(_,op)=>op==='begin'?{time:0}:{recordStart:10,encoded,snapshotEnd:{time:1,context:'running'}}}
  const r=recorder({dir},mock,report,new AbortController(),refs,()=>assert.fail('禁止播放'))
  const w=await r.segment('quiet',{}, {local:true,quiet:1})
  const file=w.tracks.A.file
  assert.ok(existsSync(join(dir,file)))
  encoded=[]
  await assert.rejects(r.segment('missing',{}, {local:true,quiet:1}),/上下文|渲染/)
  report.result({id:'S03',status:'pass',evidence:[file,'events.jsonl','metrics.csv']})
  assert.equal(report.finish().status,'pass')
  assert.equal(verifyReport(dir).status,'pass')
  rmSync(join(dir,file))
  assert.equal(verifyReport(dir).status,'unverified')
})

test('S16 关闭、浏览器与 AI 实际测量按轮次分列',t=>{
  const dir=mkdtempSync(join(tmpdir(),'hx-comparison-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const report=createReport(dir,{runId:'comparison'})
  for (const [mode,attenuationDb] of [['off',0],['native',4],['rnnoise',8]])
    report.metric({measurement:'remote',sample:'fan',round:1,mode,attenuationDb})
  const summary=report.finish()
  assert.deepEqual(summary.comparison,[{sample:'fan',round:1,off:'0.00',native:'4.00',rnnoise:'8.00'}])
  assert.match(readFileSync(join(dir,'report.md'),'utf8'),/0\.00 \| 4\.00 \| 8\.00/)
})

test('S04/S07/S24/S26 浏览器本地保护到期或成员变更后禁止发包并停轨',async()=>{
  const runtime=readFileSync(join(root,'tools/voice-e2e/browser/runtime.mjs'),'utf8')
    .replace(/^import .*$/m,'').replace('export const probe','const probe')
  for (const reason of ['lease','third','device']) {
    const track={readyState:'live',stop(){this.readyState='ended'}}
    const env={checkTarget,exactInput,pair,window:{removeEventListener(){}},performance:{timeOrigin:0,now:()=>env.time},
      time:1,clearInterval(){},track,state,config}
    vm.runInNewContext(runtime+'\n;globalThis.countsForOffline=()=>({...counts});globalThis.initForOffline=()=>{ config=globalThis.config; role="A"; lease=12; tracks.add(track); input=track; permitted=true; app={state:()=>state,disconnect(){}}; bound=current();return probe }',env)
    const p=env.initForOffline()
    assert.ok(p.allow())
    assert.ok(p.receive(2,100))
    assert.ok(!p.receive(99,100))
    p.decoded(2);p.scheduled(2);p.scheduled(2);p.played(2);p.skipped(2,3);p.skipped(99,20);p.decoded(99)
    const observed=env.countsForOffline();assert.equal(observed.decoded,1);assert.equal(observed.scheduled,2);assert.equal(observed.played,1);assert.equal(observed.skipped,3)
    if (reason==='lease') env.time=13
    else if (reason==='third') p.state({...state,tree:[{...room,clients:[...clients,{id:99}]}]})
    else assert.throws(()=>p.unavailable(Error('device missing')))
    assert.ok(!p.allow())
    await assert.rejects(env.window.__hxVoice({op:'heartbeat'}))
    assert.equal(track.readyState,'ended')
  }
})
