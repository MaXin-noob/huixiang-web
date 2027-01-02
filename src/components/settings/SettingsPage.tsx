import { useEffect, useRef, useState, type ChangeEvent, type ReactNode, type RefObject } from 'react';
import { Button, Input, Modal, Radio, RadioGroup, Select, Switch } from '@douyinfe/semi-ui';
import {
  IconBell,
  IconClose,
  IconComment,
  IconDesktop,
  IconMicrophone,
  IconUser,
  IconVersionStroked,
} from '@douyinfe/semi-icons';
import { version as webVersion } from '../../../package.json';
import { WEB_RELEASE_NOTES } from '../../release-notes';
import { githubStatus, mapayStatus, unbindGithub, unbindMapay, type MapayProvider, type MapayStatus } from '../../account';
import { gatewayUrl } from '../../gatewayOrigin';
import { clientPlatformLabel, getHuiXiangClient } from '../../clientEnv';
import {
  DEFAULT_MIC_PROCESSING,
  POKE_TEXT_MAX,
  type AccountState,
  type MicMode,
  type MicProcessingOptions,
  type MicRuntimeStatus,
  type NoiseMode,
  type State,
} from '../../protocol';
import { describeMicStatus } from '../../audio/mic-processing';
import {
  describeAudioDeviceError,
  enumerateAudioDevices,
  requestAudioPermission,
  type AudioDeviceOption,
} from '../../audio/devices';
import ClientSettingsSection from './ClientSettingsSection';
import MicTestPanel from '../voice/MicTestPanel';
import './settings-page.css';

type CategoryKey = 'profile' | 'notify' | 'interact' | 'voice' | 'client' | 'version';

const CATEGORIES: Array<{ key: CategoryKey; label: string; icon: ReactNode; description: string }> = [
  { key: 'profile', label: '个人资料', icon: <IconUser size="small" />, description: '昵称、头像与离开消息' },
  { key: 'notify', label: '通知', icon: <IconBell size="small" />, description: '桌面通知与开播提示' },
  { key: 'interact', label: '互动', icon: <IconComment size="small" />, description: '戳一戳文案' },
  { key: 'voice', label: '语音', icon: <IconMicrophone size="small" />, description: '说话方式' },
  { key: 'client', label: '客户端', icon: <IconDesktop size="small" />, description: '启动、窗口、浮窗与快捷键' },
  { key: 'version', label: '版本', icon: <IconVersionStroked size="small" />, description: 'Web、网关与客户端版本' },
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
  /** 通话麦克风实时电平（0–1）；麦克风测试区域在开麦通话时复用。 */
  micLevel?: number;
  /** 输入处理开关（回声消除 / 噪声抑制 / 自动增益）。 */
  micProcessing?: MicProcessingOptions;
  onMicProcessingChange?: (next: MicProcessingOptions) => void;
  micStatus?: MicRuntimeStatus;
  rnnoiseEnabled?: boolean;
  onMicRetry?: () => void;
  /** 是否允许自动开麦（进服/重连静默恢复的总开关）。 */
  autoMicEnabled?: boolean;
  onAutoMicEnabledChange?: (enabled: boolean) => void;
  /** 进服/重连时是否恢复上次开麦状态。 */
  restoreMicState?: boolean;
  onRestoreMicStateChange?: (enabled: boolean) => void;
  micGain: number;
  audioReady: boolean;
  onMicMode?: (mode: MicMode) => void;
  /** 本机麦克风设备 ID（空串 = 系统默认），仅客户端使用。 */
  micDeviceId?: string;
  onMicDeviceChange?: (id: string) => void;
  /** 本机扬声器设备 ID 与当前环境是否支持切换，仅客户端使用。 */
  outputDeviceId?: string;
  outputDeviceSupported?: boolean;
  onOutputDeviceChange?: (id: string) => void;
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
    micLevel = 0,
    micProcessing = DEFAULT_MIC_PROCESSING,
    onMicProcessingChange,
    micStatus,
    rnnoiseEnabled = false,
    onMicRetry,
    autoMicEnabled = true,
    onAutoMicEnabledChange,
    restoreMicState = true,
    onRestoreMicStateChange,
    micGain,
    audioReady,
    onMicMode,
    micDeviceId = '',
    onMicDeviceChange,
    outputDeviceId = '',
    outputDeviceSupported = false,
    onOutputDeviceChange,
    onClose,
  } = props;

  const [category, setCategory] = useState<CategoryKey>('profile');
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrollLockUntilRef = useRef(0);

  // ====== GitHub 账号绑定 ======
  const [githubState, setGithubState] = useState<{
    loading: boolean;
    bound: boolean;
    login: string;
    rememberEnabled: boolean;
    error: string;
  }>({ loading: false, bound: false, login: '', rememberEnabled: true, error: '' });
  const [githubNotice, setGithubNotice] = useState('');
  const [githubBusy, setGithubBusy] = useState(false);
  const [githubReload, setGithubReload] = useState(0);

  useEffect(() => {
    if (account.phase !== 'signedIn') {
      setGithubState({ loading: false, bound: false, login: '', rememberEnabled: true, error: '' });
      return;
    }
    let cancelled = false;
    setGithubState((prev) => ({ ...prev, loading: true, error: '' }));
    void githubStatus(account.fileToken ?? '').then((res) => {
      if (cancelled) return;
      if (!res) {
        setGithubState((prev) => ({ ...prev, loading: false, error: '读取 GitHub 绑定状态失败' }));
        return;
      }
      setGithubState({
        loading: false,
        bound: res.bound,
        login: res.login ?? '',
        rememberEnabled: res.rememberEnabled !== false,
        error: '',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [account.phase, account.fileToken, account.username, githubReload]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const githubCode = params.get('github_bind');
    const mapayCode = params.get('mapay_bind');
    const mapayType = params.get('mapay_type');
    if (!githubCode && !mapayCode) return;
    if (githubCode) {
      params.delete('github_bind');
      const text =
        githubCode === 'ok'
          ? 'GitHub 绑定成功'
          : githubCode === 'disabled'
            ? '请先开启记住登录后再绑定 GitHub'
            : githubCode === 'expired'
              ? '登录状态已过期，请重新登录后再绑定'
              : githubCode === 'login'
                ? '请先登录 myTeamSpeak 账号后再绑定'
                : 'GitHub 绑定失败，请重试';
      setGithubNotice(text);
    }
    if (mapayCode) {
      params.delete('mapay_bind');
      params.delete('mapay_type');
      const label = mapayType === 'wx' ? '微信' : mapayType === 'alipay' ? '支付宝' : 'QQ';
      const text =
        mapayCode === 'ok'
          ? `${label} 绑定成功`
          : mapayCode === 'disabled'
            ? '请先开启记住登录后再绑定'
            : mapayCode === 'expired'
              ? '登录状态已过期，请重新登录后再绑定'
              : mapayCode === 'login'
                ? '请先登录 myTeamSpeak 账号后再绑定'
                : `${label} 绑定失败，请重试`;
      setMapayNotice(text);
    }
    const rest = params.toString();
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash,
    );
  }, []);

  const startBindGithub = () => {
    window.location.href = gatewayUrl('/auth/github/bind/start');
  };

  const unbindGithubAction = async () => {
    if (githubBusy) return;
    setGithubBusy(true);
    setGithubNotice('');
    const error = await unbindGithub(account.fileToken ?? '');
    if (error) {
      setGithubNotice(error);
      setGithubBusy(false);
      return;
    }
    setGithubState((prev) => ({ ...prev, bound: false, login: '' }));
    setGithubNotice('已解绑 GitHub');
    const res = await githubStatus(account.fileToken ?? '');
    if (res) {
      setGithubState({
        loading: false,
        bound: res.bound,
        login: res.login ?? '',
        rememberEnabled: res.rememberEnabled !== false,
        error: '',
      });
    }
    setGithubBusy(false);
  };

  // ====== QQ / 微信 聚合登录绑定 ======
  const [mapayState, setMapayState] = useState<{
    loading: boolean;
    qqBound: boolean;
    qqLogin: string;
    wxBound: boolean;
    wxLogin: string;
    rememberEnabled: boolean;
    error: string;
  }>({ loading: false, qqBound: false, qqLogin: '', wxBound: false, wxLogin: '', rememberEnabled: true, error: '' });
  const [mapayNotice, setMapayNotice] = useState('');
  const [mapayBusy, setMapayBusy] = useState<'' | MapayProvider>('');
  const [mapayReload, setMapayReload] = useState(0);

  const applyMapayStatus = (res: MapayStatus) => {
    setMapayState({
      loading: false,
      qqBound: res.bindings.qq.bound,
      qqLogin: res.bindings.qq.login ?? '',
      wxBound: res.bindings.wx.bound,
      wxLogin: res.bindings.wx.login ?? '',
      rememberEnabled: res.rememberEnabled !== false,
      error: '',
    });
  };

  useEffect(() => {
    if (account.phase !== 'signedIn') {
      setMapayState({
        loading: false,
        qqBound: false,
        qqLogin: '',
        wxBound: false,
        wxLogin: '',
        rememberEnabled: true,
        error: '',
      });
      return;
    }
    let cancelled = false;
    setMapayState((prev) => ({ ...prev, loading: true, error: '' }));
    void mapayStatus(account.fileToken ?? '').then((res) => {
      if (cancelled) return;
      if (!res) {
        setMapayState((prev) => ({ ...prev, loading: false, error: '读取 QQ/微信绑定状态失败' }));
        return;
      }
      setMapayState({
        loading: false,
        qqBound: res.bindings.qq.bound,
        qqLogin: res.bindings.qq.login ?? '',
        wxBound: res.bindings.wx.bound,
        wxLogin: res.bindings.wx.login ?? '',
        rememberEnabled: res.rememberEnabled !== false,
        error: '',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [account.phase, account.fileToken, account.username, mapayReload]);

  const startBindMapay = (type: MapayProvider) => {
    window.location.href = gatewayUrl(`/auth/mapay/bind/start?type=${type}`);
  };

  const unbindMapayAction = async (type: MapayProvider) => {
    if (mapayBusy) return;
    setMapayBusy(type);
    setMapayNotice('');
    const error = await unbindMapay(account.fileToken ?? '', type);
    if (error) {
      setMapayNotice(error);
      setMapayBusy('');
      return;
    }
    const label = type === 'wx' ? '微信' : 'QQ';
    setMapayState((prev) =>
      type === 'wx' ? { ...prev, wxBound: false, wxLogin: '' } : { ...prev, qqBound: false, qqLogin: '' },
    );
    setMapayNotice(`已解绑${label}`);
    const res = await mapayStatus(account.fileToken ?? '');
    if (res) applyMapayStatus(res);
    setMapayBusy('');
  };
  const client = getHuiXiangClient();
  const [gatewayVersion, setGatewayVersion] = useState('读取中…');
  useEffect(() => {
    void fetch(gatewayUrl('/healthz'), { cache: 'no-store', signal: AbortSignal.timeout(5000) })
      .then((response) => {
        if (!response.ok) throw new Error('Gateway unavailable');
        const version = response.headers.get('x-gateway-version');
        const recorded = import.meta.env.VITE_GATEWAY_DEPLOYED_SHA;
        setGatewayVersion(version
          ? (/^[a-f0-9]{40}$/i.test(version) ? version.slice(0, 7) : version)
          : recorded ? `${recorded}（部署记录）` : '网关未提供版本');
      })
      .catch(() => setGatewayVersion('暂时无法获取'));
  }, []);
  const isClient = client !== null;
  const visibleCategories = isClient
    ? CATEGORIES
    : CATEGORIES.filter((item) => item.key !== 'client');
  const outputSwitchSupported = isClient && outputDeviceSupported;
  const [micDevices, setMicDevices] = useState<AudioDeviceOption[]>([]);
  const [outputDevices, setOutputDevices] = useState<AudioDeviceOption[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState('');
  const [devicesNotice, setDevicesNotice] = useState('');
  const [devicesReload, setDevicesReload] = useState(0);
  const permissionAttemptedRef = useRef(false);
  const devicePropsRef = useRef({
    micDeviceId,
    outputDeviceId,
    onMicDeviceChange,
    onOutputDeviceChange,
  });
  devicePropsRef.current = {
    micDeviceId,
    outputDeviceId,
    onMicDeviceChange,
    onOutputDeviceChange,
  };

  // 客户端：首次枚举发现设备没有名称时申请一次权限（拿到后立即关掉临时流），
  // 之后跟随 devicechange 刷新；已保存设备消失时回退系统默认并给出提示。
  useEffect(() => {
    if (!isClient) return;
    let cancelled = false;
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

    const load = async () => {
      if (cancelled) return;
      setDevicesLoading(true);
      setDevicesError('');
      setDevicesNotice('');
      let permissionMessage = '';
      try {
        let lists = await enumerateAudioDevices();
        if (lists.labelsMissing && !permissionAttemptedRef.current) {
          permissionAttemptedRef.current = true;
          try {
            await requestAudioPermission();
            lists = await enumerateAudioDevices();
          } catch (e) {
            permissionMessage = describeAudioDeviceError(e);
          }
        }
        if (cancelled) return;
        setMicDevices(lists.inputs);
        setOutputDevices(lists.outputs);
        const current = devicePropsRef.current;
        const missingMic =
          current.micDeviceId !== '' && !lists.inputs.some((d) => d.id === current.micDeviceId);
        const missingOutput =
          current.outputDeviceId !== '' &&
          !lists.outputs.some((d) => d.id === current.outputDeviceId);
        if (missingMic) current.onMicDeviceChange?.('');
        if (missingOutput) current.onOutputDeviceChange?.('');
        const notices: string[] = [];
        if (missingMic) notices.push('已保存的麦克风不可用，已恢复系统默认');
        if (missingOutput) notices.push('已保存的扬声器不可用，已恢复系统默认');
        if (permissionMessage) notices.push(permissionMessage);
        if (notices.length) setDevicesNotice(notices.join('；'));
      } catch (e) {
        if (!cancelled) setDevicesError(describeAudioDeviceError(e));
      } finally {
        if (!cancelled) setDevicesLoading(false);
      }
    };

    void load();
    const onDeviceChange = () => {
      void load();
    };
    if (media && typeof media.addEventListener === 'function') {
      media.addEventListener('devicechange', onDeviceChange);
      return () => {
        cancelled = true;
        media.removeEventListener('devicechange', onDeviceChange);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [isClient, devicesReload]);

  const micOptions = [
    { value: '', label: '系统默认' },
    ...micDevices.map((d) => ({ value: d.id, label: d.label })),
  ];
  const outputOptions = [
    { value: '', label: '系统默认' },
    ...outputDevices.map((d) => ({ value: d.id, label: d.label })),
  ];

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
    let current: CategoryKey = visibleCategories[0].key;
    for (const item of visibleCategories) {
      const section = content.querySelector<HTMLElement>(`#us-cat-${item.key}`);
      if (section && section.getBoundingClientRect().top - contentTop <= 24) current = item.key;
    }
    // 内容不足以把最后一节滚到顶部时，滚到底也算进入最后一节。
    if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) {
      current = visibleCategories[visibleCategories.length - 1].key;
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
          {visibleCategories.map((item) => {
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
                      <Button disabled={avatarBusy} onClick={onPickAvatar}>
                        {account.avatarUrl ? '更换头像' : '上传头像'}
                      </Button>
                      {account.avatarUrl && (
                        <Button type="danger" disabled={avatarBusy} onClick={onRemoveAvatar}>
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
              <h4 className="us-section-title">账号绑定</h4>
              <p className="us-desc">
                绑定后可直接用对应账号登录当前 myTeamSpeak 账号；绑定长期有效，可随时解绑。
              </p>
              {account.phase !== 'signedIn' ? (
                <div className="sh-set-hint">先登录 myTeamSpeak 账号后再绑定</div>
              ) : (
                <>
                  <div className="sh-set-row us-setting-row">
                    <div className="sh-set-row-text">
                      <div className="sh-set-label">GitHub</div>
                      <div className="sh-set-desc">
                        {githubState.loading
                          ? '正在读取绑定状态…'
                          : githubState.error
                            ? githubState.error
                            : githubState.bound
                              ? `已绑定 @${githubState.login}`
                              : '未绑定'}
                      </div>
                    </div>
                    {!githubState.loading && (
                      <div className="us-row">
                        {githubState.error ? (
                          <Button disabled={githubBusy} onClick={() => setGithubReload((n) => n + 1)}>
                            重试
                          </Button>
                        ) : githubState.bound ? (
                          <Button type="danger" disabled={githubBusy} onClick={() => void unbindGithubAction()}>
                            {githubBusy ? '解绑中…' : '解绑'}
                          </Button>
                        ) : (
                          <Button
                            theme="solid"
                            type="primary"
                            disabled={githubBusy || !githubState.rememberEnabled}
                            onClick={startBindGithub}
                          >
                            绑定 GitHub
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  {(
                    [
                      { key: 'qq' as const, label: 'QQ', bound: mapayState.qqBound, login: mapayState.qqLogin },
                      { key: 'wx' as const, label: '微信', bound: mapayState.wxBound, login: mapayState.wxLogin },
                    ]
                  ).map(({ key, label, bound, login }) => (
                    <div className="sh-set-row us-setting-row" key={key}>
                      <div className="sh-set-row-text">
                        <div className="sh-set-label">{label}</div>
                        <div className="sh-set-desc">
                          {mapayState.loading
                            ? '正在读取绑定状态…'
                            : mapayState.error
                              ? mapayState.error
                              : bound
                                ? `已绑定${login ? ` ${login}` : ''}`
                                : '未绑定'}
                        </div>
                      </div>
                      {!mapayState.loading && (
                        <div className="us-row">
                          {mapayState.error ? (
                            <Button disabled={mapayBusy !== ''} onClick={() => setMapayReload((n) => n + 1)}>
                              重试
                            </Button>
                          ) : bound ? (
                            <Button
                              type="danger"
                              disabled={mapayBusy !== ''}
                              onClick={() => void unbindMapayAction(key)}
                            >
                              {mapayBusy === key ? '解绑中…' : '解绑'}
                            </Button>
                          ) : (
                            <Button
                              theme="solid"
                              type="primary"
                              disabled={mapayBusy !== '' || !mapayState.rememberEnabled}
                              onClick={() => startBindMapay(key)}
                            >
                              绑定{label}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  {(!githubState.rememberEnabled || !mapayState.rememberEnabled) && (
                    <div className="sh-set-hint">请先开启记住登录后再绑定。</div>
                  )}
                  {githubNotice && (
                    <div className="sh-set-hint" role="status">
                      {githubNotice}
                    </div>
                  )}
                  {mapayNotice && (
                    <div className="sh-set-hint" role="status">
                      {mapayNotice}
                    </div>
                  )}
                </>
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

            <MicTestPanel
              micOn={micOn}
              micLevel={micLevel}
              micProcessing={micProcessing}
              micDeviceId={micDeviceId}
              rnnoiseEnabled={rnnoiseEnabled}
            />

            <div className="us-section">
              <h4 className="us-section-title">输入处理</h4>
              <p className="us-desc">
                降噪方式与回声消除、自动增益开关立即保存。正在开麦时会准备并切换采集以应用新设置，未开麦时在下次开麦生效；关闭麦克风时只保存偏好，不申请录音权限。
              </p>
              <div className="us-section-sub">
                <div className="us-device-label" id="us-noise-mode-label">降噪方式</div>
                <RadioGroup
                  className="sh-mode-group"
                  type="button"
                  value={micProcessing.noiseMode}
                  aria-label="降噪方式"
                  onChange={(e) =>
                    onMicProcessingChange?.({
                      ...micProcessing,
                      noiseMode: e.target.value as NoiseMode,
                    })
                  }
                >
                  <Radio value="off">关闭</Radio>
                  <Radio value="native">浏览器降噪</Radio>
                  {rnnoiseEnabled && <Radio value="rnnoise">AI 降噪（RNNoise）</Radio>}
                </RadioGroup>
                <p className="us-device-note">
                  {micProcessing.noiseMode === 'off'
                    ? '关闭回响请求的降噪处理；浏览器、驱动或耳机仍可能有自己的处理。'
                    : micProcessing.noiseMode === 'rnnoise'
                      ? 'AI 降噪（RNNoise）在本机处理，尝试减轻风扇等背景声，可能增加耗电和少量延迟；无法完全去掉键盘声、旁人说话或扬声器回声。'
                      : '使用浏览器提供的降噪，适合日常通话。'}
                </p>
                {micProcessing.noiseMode === 'rnnoise' && !rnnoiseEnabled && (
                  <div className="sh-set-hint" role="status">
                    AI 降噪未在当前版本开放，已保存的选择会保留；实际开麦时将自动回退并说明原因。
                  </div>
                )}
                {micStatus && (
                  <div className="us-mic-status" role="status">
                    <span>{describeMicStatus(micStatus)}</span>
                    {(micStatus.phase === 'fallback' || micStatus.phase === 'failed') &&
                      micStatus.preferredMode === 'rnnoise' &&
                      onMicRetry && (
                        <Button size="small" theme="borderless" onClick={onMicRetry}>
                          重试 AI
                        </Button>
                      )}
                  </div>
                )}
              </div>
              {(
                [
                  {
                    key: 'echoCancellation',
                    label: '回声消除',
                    desc: '减少扬声器声音被麦克风再次收进去，外放时建议开启。',
                  },
                  {
                    key: 'autoGainControl',
                    label: '自动增益',
                    desc: '自动调整麦克风灵敏度，让小声和大声更均衡。',
                  },
                ] as Array<{
                  key: 'echoCancellation' | 'autoGainControl';
                  label: string;
                  desc: string;
                }>
              ).map((item) => (
                <div className="sh-set-row us-setting-row" key={item.key}>
                  <div className="sh-set-row-text">
                    <div className="sh-set-label">{item.label}</div>
                    <div className="sh-set-desc">{item.desc}</div>
                  </div>
                  <Switch
                    className="sh-notify-switch us-notify-switch"
                    size="default"
                    checked={micProcessing[item.key]}
                    onChange={(checked) =>
                      onMicProcessingChange?.({ ...micProcessing, [item.key]: checked })
                    }
                    aria-label={item.label}
                  />
                </div>
              ))}
              <p className="us-device-note">
                三种模式都保持你原有的回声消除、自动增益、设备选择和音量；某些麦克风或系统驱动可能忽略这些开关，实际效果以设备支持为准。
              </p>
            </div>

            <div className="us-section">
              <h4 className="us-section-title">进服开麦行为</h4>
              <p className="us-desc">
                控制进入服务器或重连时是否自动打开麦克风；手动点麦克风按钮不受影响。两个开关都会保存在本机。
              </p>
              <div className="sh-set-row us-setting-row">
                <div className="sh-set-row-text">
                  <div className="sh-set-label">允许自动开麦</div>
                  <div className="sh-set-desc">
                    关闭后，进服、重连等任何自动开麦都会被阻止；你仍可手动开麦。
                  </div>
                </div>
                <Switch
                  className="sh-notify-switch us-notify-switch"
                  size="default"
                  checked={autoMicEnabled}
                  onChange={(checked) => onAutoMicEnabledChange?.(checked)}
                  aria-label="允许自动开麦"
                />
              </div>
              <div className="sh-set-row us-setting-row">
                <div className="sh-set-row-text">
                  <div className="sh-set-label">进服时恢复上次开麦状态</div>
                  <div className="sh-set-desc">
                    {autoMicEnabled
                      ? '开启后，进入服务器或重连时按上次离开时的麦克风开关自动决定是否开麦（14 天内有效）；关闭则进服保持闭麦。'
                      : '「允许自动开麦」已关闭，进服时不会自动开麦；此选项暂不生效。'}
                  </div>
                </div>
                <Switch
                  className="sh-notify-switch us-notify-switch"
                  size="default"
                  checked={restoreMicState}
                  disabled={!autoMicEnabled}
                  onChange={(checked) => onRestoreMicStateChange?.(checked)}
                  aria-label="进服时恢复上次开麦状态"
                />
              </div>
              <p className="us-device-note">
                自动开麦仍需要浏览器或客户端已经授予麦克风权限；没有权限时会保持闭麦。
              </p>
            </div>

            {isClient && (
              <div className="us-section">
                <h4 className="us-section-title">音频设备</h4>
                <p className="us-desc">
                  按这台电脑保存；插拔设备会自动刷新列表。首次读取设备名称时可能需要授权麦克风，临时占用会立即释放。
                </p>
                {devicesLoading && <div className="us-device-note">正在读取音频设备…</div>}
                {devicesNotice && (
                  <div className="us-device-note" role="status">
                    {devicesNotice}
                  </div>
                )}
                {devicesError && (
                  <div className="us-device-error" role="alert">
                    <span>{devicesError}</span>
                    <Button
                      size="small"
                      theme="borderless"
                      onClick={() => setDevicesReload((n) => n + 1)}
                    >
                      重试
                    </Button>
                  </div>
                )}
                <div className="us-device-field">
                  <label className="us-device-label" htmlFor="us-mic-device">
                    麦克风
                  </label>
                  <Select
                    id="us-mic-device"
                    className="us-device-select"
                    value={micDeviceId}
                    optionList={micOptions}
                    loading={devicesLoading}
                    disabled={devicesLoading}
                    placeholder="系统默认"
                    aria-label="麦克风设备"
                    emptyContent="没有检测到麦克风"
                    onChange={(value) => onMicDeviceChange?.(String(value ?? ''))}
                  />
                </div>
                <div className="us-device-field">
                  <label className="us-device-label" htmlFor="us-output-device">
                    扬声器
                  </label>
                  <Select
                    id="us-output-device"
                    className="us-device-select"
                    value={outputSwitchSupported ? outputDeviceId : ''}
                    optionList={outputOptions}
                    loading={devicesLoading}
                    disabled={devicesLoading || !outputSwitchSupported}
                    placeholder="系统默认"
                    aria-label="扬声器设备"
                    emptyContent="没有检测到扬声器"
                    onChange={(value) => onOutputDeviceChange?.(String(value ?? ''))}
                  />
                  {!outputSwitchSupported && (
                    <p className="us-device-note">
                      当前客户端环境不支持切换扬声器设备，将使用系统默认输出。
                    </p>
                  )}
                </div>
              </div>
            )}
          </section>

          {isClient && <ClientSettingsSection />}

          <section id="us-cat-version" className="us-cat-block" data-category="version">
            <div className="us-category-head">
              <h3 className="us-category-title">版本</h3>
              <p className="us-category-desc">查看 Web、网关与客户端版本。刷新页面可加载最新 Web 版本。</p>
            </div>
            <div className="us-section">
              <div className="us-web-version-row us-version-row">
                <div className="us-version-info">
                  <span className="us-version-label">当前 Web 版本</span>
                  <span className="us-version-value">
                    v{webVersion}
                    {__WEB_COMMIT__ ? ` · ${__WEB_COMMIT__}` : ''}
                  </span>
                </div>
                <div className="us-version-actions">
                  <Button
                    className="us-settings-check-update"
                    htmlType="button"
                    theme="borderless"
                    type="tertiary"
                    onClick={() => setReleaseNotesOpen(true)}
                  >
                    更新日志
                  </Button>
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
              </div>
              <div className="us-version-row">
                <div className="us-version-info">
                  <span className="us-version-label">网关版本</span>
                  <span className="us-version-value">{gatewayVersion}</span>
                </div>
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
      <Modal
        title="更新日志"
        visible={releaseNotesOpen}
        onCancel={() => setReleaseNotesOpen(false)}
        footer={null}
        centered
        closeOnEsc
        width="min(480px, calc(100vw - 32px))"
        zIndex={1100}
      >
        <div className="us-release-notes">
          {WEB_RELEASE_NOTES.map((release) => (
            <section className="us-release-note" key={release.version}>
              <div className="us-release-note-heading">
                <h4>v{release.version}{release.version === webVersion ? '（当前版本）' : ''}</h4>
                <span>{release.date}</span>
              </div>
              <ul>
                {release.changes.map((change) => <li key={change}>{change}</li>)}
              </ul>
            </section>
          ))}
        </div>
      </Modal>
    </div>
  );
}
