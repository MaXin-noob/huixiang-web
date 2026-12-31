// 每个说话人独立的音频时钟排程决策。单位：秒。
export const INITIAL_LEAD = 0.03;
export const MIN_LEAD = 0.01;
export const SOFT_LIMIT = 0.06;
export const SOFT_HOLD = 0.1;
export const HARD_LIMIT = 0.12;
export const RECOVERY_AUDIO = 0.05;
// 不撤回已经开始或下一渲染量子内即将开始的音源。
const COMMITTED_LEAD = 0.003;
const EPS = 0.000001;

export interface PlayoutFrame {
  sequence: number;
  duration: number;
  talkEpoch: number;
}

export interface ScheduledFrame<F extends PlayoutFrame> {
  frame: F;
  start: number;
  end: number;
}

export function planPlayout<F extends PlayoutFrame, S extends ScheduledFrame<F>>(
  now: number,
  sources: readonly S[],
  frame: F,
  softSince: number | null,
  fresh: boolean,
) {
  const live = sources.filter(source => source.end > now);
  const tail = live.reduce((end, source) => Math.max(end, source.end), now);
  const when = Math.max(now + (fresh || !live.length ? INITIAL_LEAD : MIN_LEAD), tail);
  const wait = when - now;
  const since = wait > SOFT_LIMIT + EPS ? (fresh || !live.length ? now : softSince ?? now) : null;
  const recovered = wait > HARD_LIMIT + EPS || (since !== null && now - since >= SOFT_HOLD - EPS);
  if (!recovered) {
    return { cancel: [] as S[], starts: [{ frame, when }], softSince: since, recovered, dropped: 0 };
  }

  const cancel = live.filter(source => source.start > now + COMMITTED_LEAD);
  const committedEnd = live.reduce(
    (end, source) => source.start <= now + COMMITTED_LEAD ? Math.max(end, source.end) : end,
    now,
  );
  let next = Math.max(now + INITIAL_LEAD, committedEnd);

  // 从尚未播放的连续尾部保留少量最近帧；若前一帧已断档，不拼接更早的内容。
  const kept = [frame];
  let duration = frame.duration;
  for (let i = cancel.length - 1; i >= 0; i--) {
    const previous = cancel[i].frame;
    if (previous.sequence + 1 !== kept[0].sequence || previous.talkEpoch !== frame.talkEpoch ||
        duration + previous.duration > RECOVERY_AUDIO + EPS ||
        next + duration + previous.duration - frame.duration > now + SOFT_LIMIT + EPS) break;
    kept.unshift(previous);
    duration += previous.duration;
  }
  const starts = kept.map(value => {
    const entry = { frame: value, when: next };
    next += value.duration;
    return entry;
  });
  return { cancel, starts, softSince: null, recovered, dropped: cancel.length - kept.length + 1 };
}
