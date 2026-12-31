import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, makeNames, HOST, PORT, scenarios } from './policy.mjs'
import { inspectDevices } from './windows/index.mjs'
import { instruments, serve } from './browser/server.mjs'
import { verifyReport, createReport } from './report/index.mjs'

const root = realpathSync(fileURLToPath(new URL('../../',import.meta.url)))
const workspace = dirname(root)
const ports = [45174,45175]

function version(cwd) {
  const git = (...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim()
  try { return {commit:git('rev-parse','--short','HEAD'),dirty:!!git('status','--porcelain')} }
  catch { return {commit:'unknown',dirty:null} }
}

function round(script,timeout) {
  return new Promise((resolve,reject)=>{
    const child = spawn('ego-browser',['nodejs','-e',script],{windowsHide:true,stdio:'inherit',timeout})
    child.once('error',reject)
    child.once('close',code=>code===0 ? resolve() : reject(Error('ego-browser 未正常结束，检查本轮证据')))
  })
}

async function launch(args) {
  if (process.platform!=='win32') throw Error('仅支持 Windows 虚拟声卡')
  const app = realpathSync(resolve(args.app ?? root))
  if (app!==root && app!==join(workspace,'前端')) throw Error('仅允许当前测试工作树或同级前端')
  const {rn} = instruments(app)
  const suffix = randomBytes(3).toString('hex')
  const names = makeNames(args.scenario,suffix)
  const runId = 'voice-'+args.scenario+'-'+Date.now()+'-'+suffix
  const dir = join(workspace,'.tmp','voice-e2e',runId)
  mkdirSync(dirname(dir),{recursive:true})
  mkdirSync(dir)
  console.log('本轮证据目录 '+dir)
  const servers = []
  const metadata = {runId,scenario:args.scenario,...version(app),rn,os:release(),
    gatewaySource:version(join(workspace,'网关')),gatewayRuntime:'未确认',
    host:args.remote?HOST:null,port:args.remote?PORT:null,channel:args.channelId,ports}
  const cancel = ()=>writeFileSync(join(dir,'cancel'),'cancel')
  const renew = ()=>writeFileSync(join(dir,'lease'),String(Date.now()))
  let heartbeat
  process.once('SIGINT',cancel)
  try {
    const guide = execFileSync('ego-browser',['skill'],{encoding:'utf8',windowsHide:true})
    if (!guide.includes('[ego-browser:skill] end of guide')) throw Error('无法读取 ego-browser 指南')
    metadata.browserGuide = guide.split('\n')[0].trim()
    const devices = await inspectDevices()
    if (!devices.ok) throw Error(devices.reason || '双路端点检查失败')
    for (const port of ports) servers.push(await serve(app,port,rn,args.remote))
    if (existsSync(join(dir,'cancel'))) throw Error('主动取消')
    const budget = (['full','soak'].includes(args.scenario)?args.minutes:0) + (args.scenario==='local'?3:45)
    const deadline = Date.now()+budget*60000
    const options = {...args,dir,ports,rn,metadata,names,deadline,samples:resolve(args.samples)}
    renew()
    heartbeat = setInterval(renew,1500)
    const url = new URL('./browser/round.mjs',import.meta.url).href
    const name = JSON.stringify(runId)
    const call = 'const task=await createTaskSpace('+name+'); const {run}=await import('+JSON.stringify(url)+'); await run(task,'+JSON.stringify(options)+')'
    await round(call,budget*60000+20000)
    const summary = JSON.parse(readFileSync(join(dir,'summary.json'),'utf8'))
    if (summary.results.some(item=>item.id==='S26' && item.status==='pass'))
      await round('const task=await useTaskSpace('+name+'); await task.finish({keep:[]})',30000)
    const check = verifyReport(dir)
    if (!check.integrityOk || check.status!=='pass') process.exitCode = 1
    console.log(check.status,check.reason)
  } catch (e) {
    if (!existsSync(join(dir,'events.jsonl')) && !existsSync(join(dir,'summary.json'))) {
      const report = createReport(dir,metadata)
      report.result({id:'S01',status:'unverified',reason:e.message})
      report.finish()
    }
    throw e
  } finally {
    clearInterval(heartbeat)
    process.removeListener('SIGINT',cancel)
    await Promise.allSettled(servers.map(s=>s.close()))
  }
}

export async function main(argv) {
  if (argv[0]==='--') argv=argv.slice(1)
  if (!argv.length || argv[0]==='--help') {
    console.log('voice:e2e ['+scenarios.join('|')+'] --samples=路径 --allow-virtual-mic')
    console.log('远端还需 --channel=隔离频道编号 --send-test-audio，可选 --app=../前端，长测 --minutes=30')
    console.log('voice:e2e verify 报告目录（仅离线复核）')
    return
  }
  if (argv[0]==='verify' && argv.length===2) {
    const check = verifyReport(resolve(argv[1]))
    console.log(JSON.stringify(check,null,2))
    if (!check.integrityOk || check.status!=='pass') process.exitCode = 1
    return
  }
  await launch(parseArgs(argv))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main(process.argv.slice(2)).catch(e=>{ console.error(e.message); process.exitCode=1 })
