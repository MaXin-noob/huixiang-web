// 火山引擎 RTC（veRTC）在 Web 端的一层薄封装。
//
// LiveKit 用 MediaStream + <video srcObject> 就能播；火山的 Web SDK 不同：它自己采集、自己编码，
// 渲染是把内部生成的 <video> 挂到你给的一个「容器 DOM」里（renderDom）。所以这里的封装对外只暴露
// 生命周期方法和「把容器挂上来」的入口，画面渲染完全交给 SDK。
//
// 只在 LIVE_PROVIDER=volcengine 时才会被 import 使用；@volcengine/rtc 是可选依赖，体积不小，
// 这里用静态 import 交给打包器按需 tree-shake（stream.ts 里是值引入，打包会带上，但只有火山部署会走到）。

import VERTC, {
  MediaType,
  StreamIndex,
  VideoRenderMode,
  RoomProfileType,
  type IRTCEngine,
} from '@volcengine/rtc';

import { CLARITY_PRESETS, type LiveClarity } from './liveClarity';

// 兼容：老的从 './volcrtc' 引入档位表的代码继续可用。
export { LIVE_CLARITY_OPTIONS, CLARITY_PRESETS } from './liveClarity';
export type { LiveClarity } from './liveClarity';

export interface VolcHooks {
  /** 主播侧：房间里观众数量变化。 */
  onViewers?: (n: number) => void;
  /** 主播侧：推流成功。 */
  onPublished?: () => void;
  /** 观众侧：拿到主播画面，开始播放。 */
  onRemoteLive?: (userId: string) => void;
  /** 观众侧：主播停止或掉线，画面没了。 */
  onRemoteEnded?: () => void;
  /** 任何一侧出错。 */
  onError?: (msg: string) => void;
  log?: (msg: string) => void;
}

interface PublishConfig {
  appId: string;
  token: string;
  roomId: string;
  userId: string;
  clarity: LiveClarity;
}

interface WatchConfig {
  appId: string;
  token: string;
  roomId: string;
  userId: string;
  /** 要观看的主播 clientId；其身份形如 p<clientId>_<uid>。 */
  streamerClientId: number;
}

export class VolcSession {
  private engine: IRTCEngine | null = null;
  private hooks: VolcHooks;
  private role: 'publish' | 'watch' | null = null;
  private container: HTMLElement | null = null;
  /** 观众侧：主播身份前缀，例如 p12_。 */
  private publisherId = '';
  /** 观众侧：已订阅/正在播放的主播 userId。 */
  private remoteUserId: string | null = null;
  private disposed = false;

  constructor(hooks: VolcHooks) {
    this.hooks = hooks;
  }

  /** 把画面容器挂上来（或卸下 null）。发布/观看两侧都用同一个容器。 */
  attachContainer(el: HTMLElement | null) {
    this.container = el;
    if (!el) return;
    if (this.role === 'publish') {
      // 本地预览：屏幕流挂到容器里
      try {
        this.engine?.setLocalVideoPlayer(StreamIndex.STREAM_INDEX_SCREEN, {
          renderDom: el,
          renderMode: VideoRenderMode.RENDER_MODE_FIT,
        });
      } catch (e) {
        this.hooks.log?.(`volc local preview failed: ${e}`);
      }
    } else if (this.role === 'watch' && this.remoteUserId) {
      this.renderRemote(this.remoteUserId);
    }
  }

  private renderRemote(userId: string) {
    if (!this.container) return;
    try {
      this.engine?.setRemoteVideoPlayer(StreamIndex.STREAM_INDEX_SCREEN, {
        renderDom: this.container,
        userId,
        renderMode: VideoRenderMode.RENDER_MODE_FIT,
      });
    } catch (e) {
      this.hooks.log?.(`volc remote render failed: ${e}`);
    }
  }

  private wireError() {
    this.engine?.on(VERTC.events.onError, (e) => {
      // 该回调只带 errorCode（及可选 forbiddenTime），没有 message 字段
      const msg = `火山 RTC 错误（errorCode=${e.errorCode}${e.forbiddenTime ? `, forbiddenTime=${e.forbiddenTime}` : ''}）`;
      this.hooks.log?.(`volc error: ${msg}`);
      this.hooks.onError?.(msg);
    });
  }

  async publish(cfg: PublishConfig): Promise<void> {
    const preset = CLARITY_PRESETS[cfg.clarity] ?? CLARITY_PRESETS['1080p'];
    const engine = VERTC.createEngine(cfg.appId);
    this.engine = engine;
    this.role = 'publish';
    this.wireError();

    // 观众 = 房间里除自己以外的人（我们这套只放主播 + 观众进同一房间）
    const viewers = new Set<string>();
    engine.on(VERTC.events.onUserJoined, ({ userInfo }) => {
      viewers.add(userInfo.userId);
      this.hooks.onViewers?.(viewers.size);
    });
    engine.on(VERTC.events.onUserLeave, ({ userInfo }) => {
      viewers.delete(userInfo.userId);
      this.hooks.onViewers?.(viewers.size);
    });

    await engine.joinRoom(cfg.token, cfg.roomId, { userId: cfg.userId }, {
      isAutoPublish: false,
      isAutoSubscribeAudio: false,
      isAutoSubscribeVideo: false,
      roomProfileType: RoomProfileType.communication,
    });

    if (this.disposed) return;
    await engine.setScreenEncoderConfig({
      width: preset.width,
      height: preset.height,
      frameRate: 30,
      maxKbps: preset.maxKbps,
      contentHint: 'detail',
    });
    if (this.container) this.attachContainer(this.container);
    if (this.disposed) return;
    await engine.startScreenCapture({ enableAudio: true });
    if (this.disposed) {
      await engine.stopScreenCapture().catch(() => undefined);
      return;
    }
    await engine.publishScreen(MediaType.AUDIO_AND_VIDEO);
    if (this.disposed) {
      await this.stop();
      return;
    }
    this.hooks.onPublished?.();
  }

  async watch(cfg: WatchConfig): Promise<void> {
    const engine = VERTC.createEngine(cfg.appId);
    this.engine = engine;
    this.role = 'watch';
    this.publisherId = `p${cfg.streamerClientId}`;
    this.wireError();

    const tryPlay = async (userId: string) => {
      if (userId !== this.publisherId) return;
      if (this.remoteUserId === userId) return;
      this.remoteUserId = userId;
      try {
        await engine.subscribeScreen(userId, MediaType.AUDIO_AND_VIDEO);
      } catch (e) {
        this.hooks.log?.(`volc subscribeScreen failed: ${e}`);
      }
      this.renderRemote(userId);
      this.hooks.onRemoteLive?.(userId);
    };

    engine.on(VERTC.events.onUserPublishScreen, ({ userId }) => {
      void tryPlay(userId);
    });
    // 进房时房间里已有主播在直播：onUserJoined 的 publishState 会告诉我们它有没有屏幕流
    engine.on(VERTC.events.onUserJoined, ({ userInfo, publishState }) => {
      if (publishState?.screenVideo) void tryPlay(userInfo.userId);
    });
    engine.on(VERTC.events.onUserUnpublishScreen, ({ userId }) => {
      if (userId === this.remoteUserId) {
        this.remoteUserId = null;
        this.hooks.onRemoteEnded?.();
      }
    });
    engine.on(VERTC.events.onUserLeave, ({ userInfo }) => {
      if (userInfo.userId === this.remoteUserId) {
        this.remoteUserId = null;
        this.hooks.onRemoteEnded?.();
      }
    });

    await engine.joinRoom(cfg.token, cfg.roomId, { userId: cfg.userId }, {
      isAutoPublish: false,
      isAutoSubscribeAudio: false,
      isAutoSubscribeVideo: false,
      roomProfileType: RoomProfileType.communication,
    });
  }

  /** 收掉一切：取消发布/订阅、停采集、退房、销毁引擎。可重复调用。 */
  async stop(): Promise<void> {
    this.disposed = true;
    const engine = this.engine;
    this.engine = null;
    const role = this.role;
    this.role = null;
    if (!engine) return;
    try {
      if (role === 'publish') {
        await engine.unpublishScreen(MediaType.AUDIO_AND_VIDEO).catch(() => undefined);
        await engine.stopScreenCapture().catch(() => undefined);
      } else if (role === 'watch' && this.remoteUserId) {
        await engine.unsubscribeScreen(this.remoteUserId, MediaType.AUDIO_AND_VIDEO).catch(() => undefined);
      }
      await engine.leaveRoom().catch(() => undefined);
    } finally {
      try {
        VERTC.destroyEngine(engine);
      } catch {
        // 已经销毁
      }
    }
  }
}
