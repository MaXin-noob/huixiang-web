// 会话编号与发言批次编号的纯逻辑守卫：
// 只有仍属于当前会话、当前发言批次且许可有效的 PCM/编码结果才能进入网关。

export interface SessionTicket {
  sessionId: number;
  epoch: number;
}

export interface GateState {
  sessionId: number;
  /** 当前是否允许发送（用户开麦、PTT 按住、音量非零、未断线）。 */
  permitted: boolean;
  /** 已由采集器与降噪器共同确认就绪的发言批次；0 表示尚未就绪。 */
  armedEpoch: number;
  /** 最近一次分配的发言批次编号。 */
  nextEpoch: number;
}

export function createGateState(sessionId: number): GateState {
  return { sessionId, permitted: false, armedEpoch: 0, nextEpoch: 0 };
}

export function allocateEpoch(state: GateState): number {
  state.nextEpoch += 1;
  return state.nextEpoch;
}

/** 主线程同步关闭许可：立即让旧批次失效，迟到的 PCM/编码结果都会被拒绝。 */
export function revokeGate(state: GateState): void {
  state.permitted = false;
  state.armedEpoch = 0;
  state.nextEpoch += 1;
}

export function canAcceptPcm(state: GateState, msgEpoch: number): boolean {
  return state.permitted && state.armedEpoch !== 0 && msgEpoch === state.armedEpoch;
}

export function canAcceptEncoded(
  state: GateState,
  ownerSession: number,
  ownerEpoch: number,
): boolean {
  return (
    state.permitted &&
    ownerSession === state.sessionId &&
    state.armedEpoch !== 0 &&
    ownerEpoch === state.armedEpoch
  );
}

