import type { Gateway } from './gateway';
import type { AccountState, ChannelNode, ConnectOptions, State } from './protocol';

export function mayResumeMic(start: number, now = Date.now()) {
  return now >= start && now - start <= 60_000;
}

export type RecoveryView = { message: string; stopped: boolean; waiting: boolean; mic: boolean };

type Hooks = {
  gateway: () => Gateway | null;
  open: (timeout: number) => Promise<Gateway>;
  drop: () => void;
  pause: () => boolean;
  resume: (state: State, micSince: number | null, notice: string) => void;
  render: (view: RecoveryView | null) => void;
  channel: (s: State, id: number) => ChannelNode | null;
  enabled: () => boolean;
};

const delays = [1, 2, 4, 8, 15, 30];
type Stage = 'waiting' | 'opening' | 'account' | 'server' | 'channel' | 'stopped';

export class Recovery {
  hooks!: Hooks;
  options?: ConnectOptions;
  active = false;
  generation = 0;
  private owner = '';
  private confirmed?: State;
  private pending?: { id: number; password: string };
  private passwords = new Map<number, string>();
  private stage: Stage = 'waiting';
  private start = 0;
  private deadline = 0;
  private until = 0;
  private failures = 0;
  private manual = false;
  private mic = false;
  private latest?: State;
  private timer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private created = false;
  private message = '';
  private initialChannel = 0;

  get legacy() {
    return !this.confirmed?.voiceUid || this.hooks.gateway()?.supportsRecovery === false;
  }

  reset() {
    if (this.active) this.abort();
    this.generation++;
    this.active = false;
    this.confirmed = this.pending = this.options = undefined;
    this.passwords.clear();
    this.owner = '';
    this.hooks?.render(null);
  }

  confirm(s: State, account?: AccountState) {
    const member = this.hooks.channel(s, s.ownChannel)?.clients.find(m => m.id === s.ownId);
    if (!s.ownId || !s.ownChannel || !member) return;
    this.confirmed = s;
    if (this.options) this.options.nickname = member?.nickname || s.nickname || this.options.nickname;
    if (!this.options?.guest && account?.phase === 'signedIn') this.owner = account.email || account.username;
    if (this.pending && (s.ownChannel === this.pending.id || s.error)) {
      if (!s.error && this.pending.password) this.passwords.set(this.pending.id, this.pending.password);
      this.pending = undefined;
    }
  }

  join(id: number, password: string) {
    if (this.active) {
      if (this.stage === 'stopped' || this.expired()) return;
      if (!this.latest) {
        this.pending = { id, password };
        this.mute();
        return;
      }
      this.finish(this.latest, '已取消自动返回原频道');
    }
    this.pending = { id, password };
    this.hooks.gateway()?.join(id, password);
  }

  lost(since: number, reason?: string) {
    if (!this.active) {
      if (!this.confirmed || !this.options) return false;
      this.active = true;
      this.generation++;
      this.start = since;
      this.deadline = since + 300_000;
      this.manual = false;
      this.failures = 0;
      this.pending = undefined;
      this.mic = this.hooks.pause();
      this.created = false;
      this.stage = 'waiting';
      if (!this.confirmed.voiceUid || !this.hooks.enabled()) reason ||= '当前版本仅支持手动重连';
    } else if (this.stage === 'stopped') return true;
    const g = this.hooks.gateway();
    if (g) g.blocked = true;
    if (reason || this.manual) this.stop(reason || '手动重连失败');
    else this.wait();
    return true;
  }

  private abort() {
    clearTimeout(this.timer);
    this.attempt++;
    this.latest = undefined;
    this.initialChannel = 0;
    if (this.created) this.hooks.drop();
    else if (this.stage === 'server' || this.stage === 'channel') this.hooks.gateway()?.leave();
    this.created = false;
  }

  private wait() {
    this.abort();
    this.stage = 'waiting';
    this.until = Date.now() + delays[Math.min(this.failures++, delays.length - 1)] * 1000;
    this.tick();
  }

  stop(reason = '自动重连已停止') {
    this.abort();
    this.stage = 'stopped';
    this.mic = false;
    this.show(reason);
  }

  mute() {
    this.mic = false;
    this.show(this.message);
  }

  private show(message: string) {
    this.message = message;
    this.hooks.render({ message, stopped: this.stage === 'stopped', waiting: this.stage === 'waiting', mic: this.mic });
  }

  retry(manualClick = false) {
    if (!this.active) return;
    if (this.stage === 'stopped' && manualClick) {
      this.manual = true;
      this.deadline = Date.now() + 45_000;
      this.stage = 'waiting';
    }
    if (this.stage === 'waiting') this.until = 0;
    this.tick();
  }

  private expired() {
    const now = Date.now();
    if (now < this.deadline && (this.manual || (now >= this.start && this.hooks.enabled()))) return false;
    this.stop();
    return true;
  }

  tick = () => {
    clearTimeout(this.timer);
    if (!this.active || this.stage === 'stopped' || this.expired()) return;
    const now = Date.now();
    if (this.mic && !mayResumeMic(this.start, now)) this.mute();
    if (this.stage === 'waiting') {
      if (!navigator.onLine) this.show('网络已断开，等待恢复');
      else if (now < this.until) this.show(`连接中断，${Math.ceil((this.until - now) / 1000)} 秒后重试`);
      else {
        this.stage = 'opening';
        this.until = now + 15000;
        this.show('正在连接网关…');
        const id = ++this.attempt;
        this.created = !this.hooks.gateway();
        void this.hooks.open(Math.min(15000, this.deadline - now)).then(g => {
          if (id !== this.attempt || g !== this.hooks.gateway() || this.expired()) return;
          g.blocked = true;
          this.stage = 'account';
          this.until = Date.now() + 15000;
          this.tick();
        }).catch(e => {
          if (id === this.attempt) this.lost(this.start, e?.code === 1008 ? '网关访问口令不正确' : undefined);
        });
      }
    } else if (now >= this.until) {
      if (this.latest) return this.finish(this.latest, '未能返回原频道');
      const g = this.hooks.gateway();
      if (g && now - g.lastReply >= 13000) this.created = true;
      if (this.stage === 'account' && this.owner) return this.stop('原账号不可用，请重新登录');
      this.lost(this.start);
      return;
    } else if (this.stage === 'account') {
      const g = this.hooks.gateway();
      this.show('正在确认身份…');
      if (g?.supportsRecovery === false) return this.stop('网关版本不支持恢复，请离开后重新进服');
      if (g?.supportsRecovery && navigator.onLine) {
        const a = g.account;
        if (this.owner && (!a || a.phase === 'guest')) return this.stop('登录已失效，请重新登录');
        if (!this.owner || (a?.phase === 'signedIn' && !a.identitiesLoading)) {
          if (this.owner && (this.owner !== (a?.email || a?.username) || a?.identitiesError))
            return this.stop('原账号或云身份不可用，请重新登录');
          this.stage = 'server';
          this.until = now + 15000;
          this.show('正在重新进服…');
          g.connect(this.options!, this.attempt, this.confirmed!.voiceUid);
        }
      }
    }
    const next = !navigator.onLine && this.stage === 'waiting' ? 1000 : Math.max(1, this.until - now);
    this.timer = setTimeout(this.tick, Math.min(this.stage === 'account' ? 250 : 1000, this.deadline - now, next));
  };

  snapshot(s: State) {
    if (!this.active) return false;
    if ((this.stage !== 'server' && this.stage !== 'channel') || s.recovery !== this.attempt || this.expired()) return true;
    if (s.phase === 'idle') {
      this.lost(this.start, s.disconnect?.retryable ? undefined : s.error || '服务器拒绝连接');
      return true;
    }
    const target = this.confirmed!;
    const channelId = this.pending?.id ?? target.ownChannel;
    if (s.phase !== 'connected' || !s.ownId || !s.ownChannel ||
        !this.hooks.channel(s, s.ownChannel)?.clients.some(m => m.id === s.ownId)) return true;
    if (s.voiceUid !== target.voiceUid || s.address !== target.address) {
      this.stop('服务器或身份不匹配');
      return true;
    }
    this.latest = s;
    if (s.ownChannel === channelId) this.finish(s, '');
    else if (s.joinError) {
      this.passwords.delete(channelId);
      this.finish(s, s.joinError);
    } else if (this.stage === 'channel' && s.ownChannel !== this.initialChannel) {
      this.finish(s, '服务器已调整所在频道');
    } else if (this.stage === 'server') {
      this.initialChannel = s.ownChannel;
      this.stage = 'channel';
      this.until = Date.now() + 8000;
      this.show('正在返回原频道…');
      const channel = this.hooks.channel(s, channelId);
      const password = this.pending?.password || this.passwords.get(channelId);
      if (channel?.password && !password) this.finish(s, '原频道需要密码');
      else this.hooks.gateway()?.join(channelId, password, this.attempt);
    }
    return true;
  }

  private finish(s: State, reason: string) {
    if (this.expired()) return;
    clearTimeout(this.timer);
    this.active = false;
    this.latest = undefined;
    this.created = false;
    const g = this.hooks.gateway()!;
    g.blocked = false;
    if (reason) this.pending = undefined;
    this.confirm(s, g.account);
    this.hooks.render(null);
    const name = this.hooks.channel(s, s.ownChannel)?.name;
    const short = mayResumeMic(this.start);
    this.hooks.resume(s, !reason && short && this.mic ? this.start : null,
      reason ? `${reason}，已留在${name}。麦克风已关闭。` : !short || this.manual ? '已重新连接，麦克风已关闭' : '');
  }
}
