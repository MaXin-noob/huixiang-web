/**
 * 网关云托管缩容到 0（MinNum=0）时的登录冷启动等待重试。
 *
 * 用户点登录时网关实例可能正在冷启动：openGateway()/g.open() 会连不上、连接断或超时。
 * 这时不要立刻判死——单次 open 最多等 15 秒，失败后隔 2.5 秒再试，总窗口 90 秒；
 * 90 秒还叫不醒才报「登录超时」。
 */
export const GATEWAY_WAKE_TOTAL_MS = 90_000;
export const GATEWAY_WAKE_RETRY_MS = 2_500;
export const GATEWAY_WAKE_ATTEMPT_MS = 15_000;

export class GatewayWakeTimeoutError extends Error {
  constructor() {
    super('网关连接超时');
    this.name = 'GatewayWakeTimeoutError';
  }
}

export class GatewayWakeExpiredError extends Error {
  constructor(attempts: number) {
    super(`登录超时：网关没有响应，请稍后重试或刷新页面（已尝试 ${attempts} 次）`);
    this.name = 'GatewayWakeExpiredError';
  }
}

export function gatewayWakeText(n: number): string {
  return `正在唤醒网关，请稍候…（第 ${n} 次）`;
}

/** 1008 = 网关访问口令不对，重试没用；其余（连不上、连接断、超时）都值得再等一次网关冷启动。 */
export function isGatewayWakeRetryable(err: unknown): boolean {
  return (err as { code?: number } | null | undefined)?.code !== 1008;
}

/** 单次 open 的限时等待：超时 reject GatewayWakeTimeoutError；调用方负责把这次失败连接 close 掉。 */
export function withGatewayTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      reject(new GatewayWakeTimeoutError());
    }, ms);
    promise.then(
      (v) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export interface GatewayWakeOptions<T> {
  /** 一次尝试（内部用 withGatewayTimeout 给 openGateway 的 open 限时）。 */
  attempt: (timeoutMs: number) => Promise<T>;
  /** 一次失败后、准备重试前回调；n 从 1 开始（第 1 次重试）。 */
  onRetry?: (n: number) => void;
  /** 新一轮唤醒已经开始（旧的那轮作废）时返回 true。 */
  isCancelled?: () => boolean;
}

/**
 * 反复 attempt 直到成功。总窗口 GATEWAY_WAKE_TOTAL_MS，每次失败隔 GATEWAY_WAKE_RETRY_MS 再试。
 * 成功 / 不可重试的错误直接抛出；窗口耗尽抛 GatewayWakeExpiredError。
 */
export async function runGatewayWake<T>(opts: GatewayWakeOptions<T>): Promise<T> {
  const deadline = Date.now() + GATEWAY_WAKE_TOTAL_MS;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const timeoutMs = Math.max(1, Math.min(GATEWAY_WAKE_ATTEMPT_MS, deadline - Date.now()));
    try {
      return await opts.attempt(timeoutMs);
    } catch (err) {
      if (opts.isCancelled?.()) throw err;
      if (!isGatewayWakeRetryable(err)) throw err;
      const left = deadline - Date.now();
      if (left <= 0) throw new GatewayWakeExpiredError(attempts);
      opts.onRetry?.(attempts);
      await new Promise<void>((resolve) => window.setTimeout(resolve, Math.min(GATEWAY_WAKE_RETRY_MS, left)));
      if (opts.isCancelled?.()) throw err;
    }
  }
}
