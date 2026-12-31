import { statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createSession } from './session.mjs'
import { createReport } from '../report/index.mjs'
import { prepare } from '../measure.mjs'
import { runSuite } from '../scenarios.mjs'

export async function run(task,options) {
  const {dir,metadata,deadline} = options
  const report = createReport(dir,metadata)
  const abort = new AbortController()
  let session, error
  const guard = setInterval(()=>{
    try {
      if (existsSync(join(dir,'cancel'))) throw Error('控制器已取消')
      if (Date.now() >= deadline || Date.now()-statSync(join(dir,'lease')).mtimeMs > 7000)
        throw Error('超时或控制器失联')
    } catch (e) { abort.abort(e) }
  },500)
  const stop = () => abort.abort(Error('主动取消'))
  process.once('SIGINT',stop)
  try {
    const refs = prepare(options)
    const blank = (await task.tabs()).find(tab => tab.url === 'about:blank' && tab.openedBy === 'agent')
    const pages = {A:blank ? task.page(blank.label) : await task.newPage(),B:await task.newPage()}
    session = createSession(options,pages,report,abort)
    await runSuite(options,session,report,abort,refs)
  } catch (e) {
    error = abort.signal.reason ?? e
    abort.abort(error)
  } finally {
    clearInterval(guard)
    process.removeListener('SIGINT',stop)
    try { await session?.stop() }
    catch (e) { error ??= e }
    if (error) report.result({id:'S26',status:'unverified',reason:'中止或清理未确认 '+error.message})
    else report.result({id:'S26',status:'pass',reason:'正常退出，关闭测试轨道及取样节点',evidence:['events.jsonl']})
    const summary = report.finish()
    console.log('voice-e2e '+summary.status)
  }
  if (error?.message.includes('人工阅读')) {
    await task.handOff()
    console.log('请在两个测试页分别阅读协议，自行决定是否同意，再按需重新发起测试。')
  } else if (error) throw error
}
