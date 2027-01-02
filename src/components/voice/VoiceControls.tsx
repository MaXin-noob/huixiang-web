import { Button } from "@douyinfe/semi-ui";
import { IconMicrophone, IconMicrophoneOff, IconVolume2, IconMoon } from "@douyinfe/semi-icons";
import { type StreamState } from "../../stream";
import { type AccountState, type Member, type MicMode, type State } from "../../protocol";
import VolumePopover from "./VolumePopover";
import { Avatar } from "../MemberAvatar";
import { useEffect } from "react";


interface Props {
  state: State;
  ownMember: Member | null;
  avatarToken: string;
  account: AccountState;
  stream: StreamState;
  recovering: boolean | undefined;
  micOn: boolean;
  micGain: number;
  micMode: MicMode;
  pttHeld: boolean;
  onPttHold: ((held: boolean) => void) | undefined;
  onMicGain: ((v: number) => void) | undefined;
  onToggleInput: () => void;
  outputGain: number;
  onOutputGain: ((v: number) => void) | undefined;
  onToggleOutput: () => void;
  away: boolean;
  onToggleAway: ((away: boolean) => void) | undefined;
  settingsOpen: boolean;
  serverSettingsOpen: boolean;
}

export default function VoiceControls({
  state,
  ownMember,
  avatarToken,
  account,
  stream,
  recovering,
  micOn,
  micGain,
  micMode,
  pttHeld,
  onPttHold,
  onMicGain,
  onToggleInput,
  outputGain,
  onOutputGain,
  onToggleOutput,
  away,
  onToggleAway,
  settingsOpen,
  serverSettingsOpen,
}: Props) {


  // 按住说话：仅在 ptt 模式下监听空格键。输入框里打空格要正常输入，故跳过可编辑元素。
  useEffect(() => {
    if (micMode !== 'ptt' || settingsOpen || serverSettingsOpen) return;
    const editable = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        el.isContentEditable ||
        !!el.closest('[role="radio"],[role="switch"],[role="button"],[role="slider"],[role="checkbox"]')
      );
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || editable(e.target)) return;
      e.preventDefault();
      onPttHold?.(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      // 松键永远释放，避免焦点移到可编辑控件后收不到 release。
      onPttHold?.(false);
    };
    const release = () => onPttHold?.(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      onPttHold?.(false);
    };
  }, [micMode, onPttHold, settingsOpen, serverSettingsOpen]);

  return (
    <footer className="sh-me">
          <Avatar
            id={state.ownId}
            name={ownMember?.nickname ?? state.nickname}
            avatar={ownMember?.avatar}
            myTeamSpeakAvatar={ownMember?.myTeamSpeakAvatar}
            ownId={state.ownId}
            avatarToken={avatarToken}
            accountAvatar={account.avatarUrl}
            size={38}
            live={stream.sharing !== null}
          />
          <div className="sh-me-info">
            <div className="sh-me-name">{ownMember?.nickname ?? state.nickname}</div>
            <div className="sh-me-status">
              <span className={`sh-me-dot${state.away ? ' away' : ''}`} />
              {recovering ? '连接已断开 · 麦克风关闭' : state.away ? '离开中' : micOn && micGain > 0 ? '在线 · 麦克风开启' : '在线 · 麦克风关闭'}
            </div>
          </div>
          <div className="sh-me-actions">
            {micMode === 'ptt' && (
              <Button
                className={`sh-me-btn${pttHeld ? ' on' : ''} btn-semi`}
                htmlType="button"
                title="按住说话（也可按住空格键）"
                aria-label="按住说话"
                aria-pressed={pttHeld}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  onPttHold?.(true);
                }}
                onPointerUp={() => onPttHold?.(false)}
                onPointerCancel={() => onPttHold?.(false)}
                onPointerLeave={() => onPttHold?.(false)}
              >
                <IconMicrophone size="small" />
              </Button>
            )}
            <VolumePopover
              title="麦克风音量"
              value={micGain}
              onChange={(v) => onMicGain?.(v)}
              trigger="hover"
            >
              <Button
                className={`sh-me-btn${micOn && micGain > 0 ? ' on' : ''} btn-semi`}
                htmlType="button"
                title={micOn && micGain > 0 ? '点击闭麦（悬停调音量）' : '点击开麦（悬停调音量）'}
                aria-label={micOn && micGain > 0 ? '闭麦' : '开麦'}
                aria-pressed={micOn && micGain > 0}
                onClick={() => {
                  if (!micOn) {
                    void onToggleInput();
                  } else if (micGain === 0) {
                    onMicGain?.(1);
                  } else {
                    void onToggleInput();
                  }
                }}
              >
                {micOn && micGain > 0 ? <IconMicrophone size="small" /> : <IconMicrophoneOff size="small" />}
              </Button>
            </VolumePopover>
            <VolumePopover
              title="扬声器音量"
              value={state.outputMuted ? 0 : outputGain}
              onChange={(v) => onOutputGain?.(v)}
              zeroHint="为 0 时你听不到声音"
              trigger="hover"
            >
              <Button
                className={`sh-me-btn${state.outputMuted || outputGain === 0 ? '' : ' on'} btn-semi`}
                htmlType="button"
                title={
                  state.outputMuted || outputGain === 0
                    ? '点击取消静音（悬停调音量）'
                    : '点击静音（悬停调音量）'
                }
                aria-label={state.outputMuted || outputGain === 0 ? '取消静音' : '静音'}
                aria-pressed={state.outputMuted || outputGain === 0}
                onClick={onToggleOutput}
              >
                {state.outputMuted || outputGain === 0 ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M3 9v6h4l5 4V5L7 9H3Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                    <path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    <path d="M3 3l18 18" stroke="var(--sh-bg-rail)" strokeWidth="4" strokeLinecap="round" />
                    <path d="M3 3l18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : (
                  <IconVolume2 size="small" />
                )}
              </Button>
            </VolumePopover>
            <div className="sh-me-away">
              <Button
                className={`sh-me-btn${away ? ' on' : ''} btn-semi`}
                htmlType="button"
                title={away ? '离开中，点击取消暂离' : '点击暂离'}
                aria-label={away ? '取消暂离' : '暂离'}
                aria-pressed={away}
                onClick={() => onToggleAway?.(!away)}
              >
                <IconMoon size="small" />
              </Button>
            </div>
          </div>
        </footer>
  );
}
