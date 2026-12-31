const ROLE_PATTERNS = Object.freeze({
  A: /^\s*voicemeeter\s+(?:vaio\s+)?input(?:\s*\(|$)/i,
  B: /^\s*voicemeeter\s+aux\s+(?:vaio\s+)?input(?:\s*\(|$)/i,
});

function normalizeDevice(device) {
  if (!device || !Number.isInteger(device.id) || device.id < 0 || typeof device.name !== 'string') {
    return null;
  }
  return {
    id: device.id,
    name: device.name.trim(),
    channels: Number.isInteger(device.channels) ? device.channels : 0,
  };
}

export function selectRoleEndpoints(rawDevices) {
  const devices = (Array.isArray(rawDevices) ? rawDevices : [])
    .map(normalizeDevice)
    .filter(Boolean);
  const endpoints = { A: null, B: null };
  const problems = [];

  for (const role of ['A', 'B']) {
    const matches = devices.filter((device) => ROLE_PATTERNS[role].test(device.name));
    if (matches.length === 1) {
      endpoints[role] = { ...matches[0] };
    } else if (matches.length === 0) {
      problems.push(`${role} 路未找到 Voicemeeter ${role === 'A' ? 'Input' : 'Aux Input'}`);
    } else {
      problems.push(`${role} 路匹配到多个虚拟播放端点`);
    }
  }

  if (endpoints.A && endpoints.B && endpoints.A.id === endpoints.B.id) {
    problems.push('A、B 两路指向了同一端点');
  }

  return {
    ok: problems.length === 0,
    reason: problems.length > 0 ? problems.join('；') : undefined,
    devices,
    endpoints,
  };
}
