import { useRef, useState, type ChangeEvent, type ReactNode, type RefObject } from 'react';
import { Button, Input, Radio, RadioGroup, Switch } from '@douyinfe/semi-ui';
import {
  IconBell,
  IconClose,
  IconComment,
  IconMicrophone,
  IconUser,
  IconVersionStroked,
} from '@douyinfe/semi-icons';
import { version as webVersion } from '../../package.json';
import { clientPlatformLabel, getHuiXiangClient } from '../clientEnv';
import { POKE_TEXT_MAX, type AccountState, type MicMode, type State } from '../protocol';
import './settings-page.css';

type CategoryKey = 'profile' | 'notify' | 'interact' | 'voice' | 'version';

const CATEGORIES: Array<{ key: CategoryKey; label: string; icon: ReactNode; description: string }> = [
  { key: 'profile', label: '个人资料', icon: <IconUser size="small" />, description: '昵称、头像与离开消息' },
  { key: 'notify', label: '通知', icon: <IconBell size="small" />, description: '桌面通知与开播提示' },
  { key: 'interact', label: '互动', icon: <IconComment size="small" />, description: '戳一戳文案' },
  { key: 'voice', label: '语音', icon: <IconMicrophone size="small" />, description: '说话方式' },
  { key: 'version', label: '版本', icon: <IconVersionStroked size="small" />, description: 'Web 与客户端版本' },
];

const NICKNAME_MAX = 30;

export interface SettingsPageProps {
  account: AccountState;
  state: State;
  /** 当前登录身份在服务器里的昵称，没有就传 state.nickname。 */
  ownMemberName: string;
  /** 已经渲染好的头像组件（沿用 ServerHome 里的 Avatar）。 */
  avatar: ReactNode;
  avatarFileRef: RefObject<HTMLInputElement>;
  avatarBusy: boolean;
  nicknameDraft: string;
  onNicknameDraftChange: (value: string) => void;
  onSaveNickname: () => void;
  awayMsgDraft: string;
  awayMessage: string;
  onAwayMsgDraftChange: (value: string) => void;
  onSaveAwayMessage: () => void;
  onAvatarFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onPickAvatar: () => void;
  onRemoveAvatar: () => void;
  notifyOn: boolean;
  notifySupported: boolean;
  notifyPermissionState: NotificationPermission | 'unsupported';
  onToggleNotify?: () => void;
  liveNotifyOn: boolean;
  onToggleLiveNotify?: () => void;
  pokeText?: string;
  onPokeText?: (value: string) => void;
  micMode: MicMode;
  micOn: boolean;
  micGain: number;
  audioReady: boolean;
  onMicMode?: (mode: MicMode) => void;
  onClose: () => void;
}

/** 整页设置：顶栏 + 左侧分类 + 右侧滚动区（scroll spy）。 */
export default function SettingsPage(props: SettingsPageProps) {
  const {
    account,
    state,
    ownMemberName,
    avatar,
    avatarFileRef,
    avatarBusy,
    nicknameDraft,
    onNicknameDraftChange,
    onSaveNickname,
    awayMsgDraft,
    awayMessage,
    onAwayMsgDraftChange,
    onSaveAwayMessage,
    onAvatarFile,
    onPickAvatar,
    onRemoveAvatar,
    notifyOn,
    notifySupported,
    notifyPermissionState,
    onToggleNotify,
    liveNotifyOn,
    onToggleLiveNotify,
    pokeText = '',
    onPokeText,
    micMode,
    micOn,
    micGain,
    audioReady,
    onMicMode,
    onClose,
  } = props;

  const [category, setCategory] = useState<CategoryKey>('profile');
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrollLockUntilRef = useRef(0);
  const client = getHuiXiangClient();
  const isClient = client !== null;

  const prefersReducedMotion = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scrollToCategory = (key: CategoryKey) => {
    const content = contentRef.current;
    if (!content) return;
    const target = content.querySelector<HTMLElement>(`#us-cat-${key}`);
    if (!target) return;
    const top =
      target.getBoundingClientRect().top -
      content.getBoundingClientRect().top +
      content.scrollTop;
    scrollLockUntilRef.current = Date.now() + 800;
    setCategory(key);
    content.scrollTo({
      top: Math.max(0, top),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };

  const syncActiveCategory = () => {
    if (Date.now() < scrollLockUntilRef.current) return;
    const content = contentRef.current;
    if (!content) return;
    const contentTop = content.getBoundingClientRect().top;
    let current: CategoryKey = CATEGORIES[0].key;
    for (const item of CATEGORIES) {
      const section = content.querySelector<HTMLElement>(`#us-cat-${item.key}`);
      if (section && section.getBoundingClientRect().top - contentTop <= 24) current = item.key;
    }
    // 内容不足以把最后一节滚到顶部时，滚到底也算进入最后一节。
    if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) {
      current = CATEGORIES[CATEGORIES.length - 1].key;
    }
    setCategory(current);
  };

  const notifyHint = !notifySupported
    ? isClient
      ? '当前客户端环境不支持桌面通知，请检查系统通知设置。'
      : '当前浏览器不支持桌面通知（需要 HTTPS 或 localhost 打开）。'
    : notifyPermissionState === 'denied'
      ? isClient
        ? '通知权限已被拒绝，请在 Windows 系统设置中允许回响发送通知后重试。'
        : '通知权限已被拒绝，请在浏览器站点设置中允许通知后重试。'
      : notifyPermissionState === 'default' && isClient
        ? '通知权限尚未授予；如未看到系统授权弹窗，请重新打开开关重试。'
        : '';

  return (
    <div className="us-settings-page" role="dialog" aria-modal="true" aria-label="设置">
      <header className="us-settings-topbar">
        <h2 className="us-settings-title">设置</h2>
        <Button
          className="us-settings-close"
          htmlType="button"
          theme="borderless"
          type="tertiary"
          icon={<IconClose />}
          aria-label="关闭设置"
          onClick={onClose}
        />
      </header>

      <div className="us-settings-body">
        <nav className="us-settings-nav" aria-label="设置分类">
          {CATEGORIES.map((item) => {
            const active = category === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`us-settings-nav-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                aria-controls={`us-cat-${item.key}`}
                title={item.description}
                onClick={() => scrollToCategory(item.key)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="us-settings-content" ref={contentRef} onScroll={syncActiveCategory}>
          <section id="us-cat-profile" className="us-cat-block" data-category="profile">
            <div className="us-category-head">
              <h3 className="us-category-title">个人资料</h3>
              <p className="us-category-desc">管理昵称、头像和离开消息。</p>
            </div>

            <div className="us-section">
              <h4 className="us-section-title">昵称</h4>
              <p className="us-desc">修改后在服务器和所有客户端（含官方客户端）都会同步显示。</p>
              <div className="us-row">
                <Input
                  value={nicknameDraft}
                  onChange={(v) => onNicknameDraftChange(v)}
                  placeholder="输入新的昵称"
                  maxLength={NICKNAME_MAX}
                  showClear
                  aria-label="昵称"
                  onEnterPress={onSaveNickname}
                />
                <Button
                  theme="solid"
                  type="primary"
                  disabled={!nicknameDraft.trim() || nicknameDraft.trim() === ownMemberName}
                  onClick={onSaveNickname}
                >
                  保存
                </Button>
              </div>
            </div>

            <div className="us-section">
              <h4 className="us-section-title">头像</h4>
              <div className="sh-avatar-row us-avatar-row">
                {avatar}
                <div className="sh-avatar-info">
                  <div className="sh-set-label">
                    {account.phase === 'signedIn' ? account.username || state.nickname : state.nickname || '游客'}
                  </div>
                  <div className="sh-set-desc">
                    {account.phase === 'signedIn'
                      ? account.email || '设置一张头像，服务器与其他客户端都能看到。'
                      : '游客身份没有账号头像，登录 myTeamSpeak 后即可上传。'}
                  </div>
                  {account.phase === 'signedIn' && (
                    <div className="sh-avatar-actions">
                      <input ref={avatarFileRef} type="file" accept="image/*" hidden onChange={onAvatarFile} />
                      <Button size="small" disabled={avatarBusy} onClick={onPickAvatar}>
                        {account.avatarUrl ? '更换头像' : '上传头像'}
                      </Button>
                      {account.avatarUrl && (
                        <Button size="small" type="danger" disabled={avatarBusy} onClick={onRemoveAvatar}>
                          删除头像
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {account.phase !== 'signedIn' && (
                <div className="sh-set-hint">提示：头像属于 myTeamSpeak 账号，先在连接页登录后再来设置。</div>
              )}
            </div>

            <div className="us-section">
              <h4 className="us-section-title">离开消息</h4>
              <p className="us-desc">暂离后别人把鼠标悬停在你的名字上时会看到这条留言；留空则不显示。</p>
              <div className="us-row">
                <Input
                  value={awayMsgDraft}
                  onChange={(v) => onAwayMsgDraftChange(v)}
                  placeholder="例如：吃饭去了，一会儿回来"
                  maxLength={120}
                  showClear
                  aria-label="离开消息"
                  onEnterPress={onSaveAwayMessage}
                />
                <Button
                  theme="solid"
                  type="primary"
                  disabled={awayMsgDraft.trim() === awayMessage.trim()}
                  onClick={onSaveAwayMessage}
                >
                  保存
                </Button>
              </div>
            </div>
          </section>

          <section id="us-cat-notify" className="us-cat-block" data-category="notify">
            <div className="us-category-head">
              <h3 className="us-category-title">通知</h3>
              <p className="us-category-desc">控制桌面通知和开播时的频道提示。</p>
            </div>

            <div className="us-section">
              <div className="sh-set-row us-setting-row">
                <div className="sh-set-row-text">
                  <div className="sh-set-label">桌面通知</div>
                  <div className="sh-set-desc">收到私聊或不在当前频道的新消息时，弹出系统通知。</div>
                </div>
                <Switch
                  className="sh-notify-switch us-notify-switch"
                  size="default"
                  checked={notifyOn}
                  disabled={!notifySupported && !isClient}
                  onChange={() => onToggleNotify?.()}
                  aria-label="桌面通知"
                />
              </div>
              {notifyHint && <div className="sh-set-hint">{notifyHint}</div>}
            </div>

            <div className="us-section">
              <div className="sh-set-row us-setting-row">
                <div className="sh-set-row-text">
                  <div className="sh-set-label">开播时在聊天通知</div>
                  <div className="sh-set-desc">
                    开始网页直播后，自动在当前频道发一条带观看链接的消息，方便其他客户端的人点开观看。
                  </div>
                </div>
                <Switch
                  className="sh-notify-switch us-notify-switch"
                  size="default"
                  checked={liveNotifyOn}
                  onChange={() => onToggleLiveNotify?.()}
                  aria-label="开播时在聊天通知"
                />
              </div>
            </div>
          </section>

          <section id="us-cat-interact" className="us-cat-block" data-category="interact">
            <div className="us-category-head">
              <h3 className="us-category-title">互动</h3>
              <p className="us-category-desc">自定义别人戳你时看到的提示。</p>
            </div>
            <div className="us-section">
              <h4 className="us-section-title">戳一戳消息</h4>
              <p className="us-desc">别人被你戳时看到的内容；留空则显示默认的「戳了你一下」。</p>
              <Input
                value={pokeText}
                onChange={(v) => onPokeText?.(v)}
                placeholder="戳了你一下"
                maxLength={POKE_TEXT_MAX}
                showClear
                aria-label="戳一戳消息"
              />
            </div>
          </section>

          <section id="us-cat-voice" className="us-cat-block" data-category="voice">
            <div className="us-category-head">
              <h3 className="us-category-title">语音</h3>
              <p className="us-category-desc">选择说话时麦克风何时发送声音。</p>
            </div>
            <div className="us-section">
              <h4 className="us-section-title">说话方式</h4>
              <p className="us-desc">
                自动：检测到人声才发送；常开：一直发送；按住说话：按住空格键或左栏底部的麦克风按钮时才发送。
              </p>
              <RadioGroup
                className="sh-mode-group"
                type="button"
                value={micMode}
                aria-label="说话方式"
                onChange={(e) => onMicMode?.(e.target.value as MicMode)}
              >
                <Radio value="auto">自动</Radio>
                <Radio value="open">常开</Radio>
                <Radio value="ptt">按住说话</Radio>
              </RadioGroup>
              {micMode === 'ptt' && (
                <div className="sh-set-hint sh-ptt-hint">
                  {micOn && micGain > 0
                    ? '按住空格键（或左栏底部麦克风按钮）说话，松开即停止发送。'
                    : '按住说话需先开启麦克风（左栏底部麦克风按钮）。'}
                  {!audioReady && ' 当前浏览器不支持语音编码（需 WebCodecs）。'}
                </div>
              )}
            </div>
          </section>

          <section id="us-cat-version" className="us-cat-block" data-category="version">
            <div className="us-category-head">
              <h3 className="us-category-title">版本</h3>
              <p className="us-category-desc">查看当前 Web 与客户端版本；刷新页面可加载最新 Web 版本。</p>
            </div>
            <div className="us-section">
              <div className="us-version-row">
                <div className="us-version-info">
                  <span className="us-version-label">当前 Web 版本</span>
                  <span className="us-version-value">v{webVersion}</span>
                </div>
                <Button
                  className="us-settings-check-update"
                  htmlType="button"
                  theme="borderless"
                  type="tertiary"
                  onClick={() => window.location.reload()}
                >
                  刷新页面
                </Button>
              </div>
              <div className="us-version-row">
                <div className="us-version-info">
                  <span className="us-version-label">客户端版本</span>
                  <span className="us-version-value">
                    {client
                      ? client.version
                        ? `v${client.version}${client.platform ? ` · ${clientPlatformLabel(client.platform)}` : ''}`
                        : clientPlatformLabel(client.platform) || '已检测到客户端'
                      : '浏览器访问'}
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
