// Pure invariants shared by the coordinator and both test pages.
export const HOST = 'ts6.xinmouren.cn'
export const PORT = 9987
export const roles = ['A', 'B']
export const scenarios = ['local', 'basic', 'quality', 'duplex', 'recovery', 'soak', 'full']
export const opposite = role => role === 'A' ? 'B' : 'A'

export function checkTarget(opts, nick) {
  if (opts.host !== HOST || opts.port !== PORT || opts.guest !== true ||
      !nick || opts.nickname !== nick || opts.cloudIdentityId || opts.password) throw Error('仅允许指定游客连接目标测试服')
}

export function makeNames(scenario, suffix) {
  const label = ['校准', '通话', '降噪', '双向', '重连', '长测', '全测'][scenarios.indexOf(scenario)]
  if (!label || !/^[a-z0-9]{4,6}$/i.test(suffix)) throw Error('无效的测试编号')
  return { A: label + '甲' + suffix + '功能测试', B: label + '乙' + suffix + '功能测试' }
}

export function exactInput(devices, role) {
  if (!roles.includes(role)) throw Error('未指定端点')
  // Modern Banana Out B1/B2 and the corresponding legacy VAIO/AUX recording endpoints.
  const pattern = role === 'A'
    ? /^Voicemeeter (?:Out B1|Output)(?: \(VB-Audio VoiceMeeter VAIO\))?$/i
    : /^Voicemeeter (?:Out B2(?: \(VB-Audio VoiceMeeter (?:AUX )?VAIO\))?|AUX Output(?: \(VB-Audio VoiceMeeter AUX VAIO\))?)$/i
  const found = devices.filter(d => d.kind === 'audioinput' && pattern.test(d.label.trim()) &&
    d.deviceId && !['default', 'communications'].includes(d.deviceId))
  if (found.length !== 1) throw Error('不能唯一识别虚拟麦克风 ' + role)
  return found[0].deviceId
}

function channel(nodes, id) {
  for (const node of nodes ?? []) {
    if (node.id === id) return node
    const child = channel(node.children, id)
    if (child) return child
  }
}

export function pair(state, config, role) {
  const { names, channelId } = config
  if (state?.phase !== 'connected' || !channelId || state.ownChannel !== channelId ||
      ![HOST, HOST + ':' + PORT].includes(state.address)) return null
  const room = channel(state.tree, channelId)
  if (!room || room.spacer || !Number.isInteger(room.codec) || !Array.isArray(room.clients) || room.clients.length !== 2) return null
  const me = room.clients.find(m => m.id === state.ownId)
  const peer = room.clients.find(m => m.id !== state.ownId)
  if (![me,peer].every(m=>Number.isSafeInteger(m?.id) && m.id>0) ||
      me.nickname !== names[role] || peer.nickname !== names[opposite(role)]) return null
  if (!room.clients.every(m => m.isTalker || m.talkPower >= room.neededTalkPower)) return null
  return { own: me.id, peer: peer.id, codec: room.codec }
}

export function validatePair(a, b) {
  if (!a?.pair || !b?.pair || a.pair.own === b.pair.own || a.pair.own !== b.pair.peer || b.pair.own !== a.pair.peer ||
      a.pair.codec !== b.pair.codec) throw Error('双端未互认或频道不隔离')
}

export function parseArgs(argv) {
  const [scenario,...args] = argv
  if (!scenarios.includes(scenario)) throw Error('请选择场景 ' + scenarios.join(', '))
  const flags = new Map()
  for (const arg of args) {
    const [,name,value] = /^--(samples|channel|minutes|app|allow-virtual-mic|send-test-audio)(?:=(.+))?$/.exec(arg) ?? []
    if (!name || flags.has(name) || ['allow-virtual-mic','send-test-audio'].includes(name) !== (value === undefined))
      throw Error('未知、缺值或重复参数')
    flags.set(name,value)
  }
  const remote = scenario !== 'local'
  for (const key of ['channel','minutes']) {
    if (flags.has(key) && !/^[1-9]\d*$/.test(flags.get(key))) throw Error('编号与分钟数必须为正整数')
  }
  const channelId = Number(flags.get('channel') ?? 0)
  const minutes = Number(flags.get('minutes') ?? 30)
  if (!flags.has('allow-virtual-mic') || !flags.has('samples')) throw Error('需指定 --samples=路径 和 --allow-virtual-mic')
  if (remote && (!flags.has('send-test-audio') || !Number.isSafeInteger(channelId) || channelId <= 0))
    throw Error('远端需要 --send-test-audio 和 --channel=隔离频道编号')
  if (!remote && (flags.has('send-test-audio') || flags.has('channel'))) throw Error('本地检查不能指定远端参数')
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440 ||
      (flags.has('minutes') && !['soak','full'].includes(scenario))) throw Error('长测时长须为 1 到 1440 分钟')
  return { scenario, channelId, minutes, remote, samples: flags.get('samples'), app: flags.get('app') }
}
