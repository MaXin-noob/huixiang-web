export const START_MARKER_PREFIX = 'HUIXIANG_WAVE_STARTED ';

export function splitHostLine(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith(START_MARKER_PREFIX)) {
    const value = trimmed.slice(START_MARKER_PREFIX.length).trim();
    if (/^\d+$/.test(value)) {
      return { type: 'start', startedAt: Number(value) };
    }
  }
  return { type: 'payload', line };
}
