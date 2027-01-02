import type { State, AccountState, ServerInfo as ServerInfoData } from "../../protocol";
import type { StreamState } from "../../stream";
import { Button } from "@douyinfe/semi-ui";
import { IconClose, IconExit, IconSetting } from "@douyinfe/semi-icons";
import { type Member } from "../../protocol";
import { Avatar } from "../MemberAvatar";
import { fmtUptime } from "../serverHomeFormat";
import ServerInfo from "./ServerInfo";
import ChannelTree from "./ChannelTree";
import VoiceControls from "../voice/VoiceControls";
import ShareDialog from "./ShareDialog";
import ServerSettingsDialog from "../settings/ServerSettingsDialog";


interface Props {
  state: State;
  setMoreOpen: React.Dispatch<React.SetStateAction<boolean>>;
  online: number;
  maxClients: number | null;
  account: AccountState;
  avatarToken: string;
  ownMember: Member | null;
  stream: StreamState;
  moreOpen: boolean;
  info: ServerInfoData | null;
  uptimeSec: number | null;
  createdAt: string | null;
  copyAddress: () => Promise<void>;
  openServerSettings: () => void;
  onDisconnect: () => void;
  serverInfoProps: React.ComponentProps<typeof ServerInfo>;
  channelTreeProps: React.ComponentProps<typeof ChannelTree>;
  voiceControlsProps: React.ComponentProps<typeof VoiceControls>;
  shareDialogProps: React.ComponentProps<typeof ShareDialog>;
  serverSettingsDialogProps: React.ComponentProps<typeof ServerSettingsDialog>;
}

export default function ChannelRail({
  state,
  setMoreOpen,
  online,
  maxClients,
  account,
  avatarToken,
  ownMember,
  stream,
  moreOpen,
  info,
  uptimeSec,
  createdAt,
  copyAddress,
  openServerSettings,
  onDisconnect,
  serverInfoProps,
  channelTreeProps,
  voiceControlsProps,
  shareDialogProps,
  serverSettingsDialogProps,
}: Props) {
  return (
    <aside className="sh-rail">
        <ServerInfo {...serverInfoProps} />

        <ChannelTree {...channelTreeProps} />

        <VoiceControls {...voiceControlsProps} />

        <ShareDialog {...shareDialogProps} />

        <ServerSettingsDialog {...serverSettingsDialogProps} />

        {moreOpen && (
          <>
            <div className="sh-more-backdrop" onClick={() => setMoreOpen(false)} />
            <div className="sh-more">
              <div className="sh-more-bar">
                <span className="sh-more-bar-title">服务器信息</span>
                <Button className="sh-more-close btn-semi" htmlType="button" onClick={() => setMoreOpen(false)} title="关闭">
                  <IconClose size="small" />
                </Button>
              </div>

              <div className="sh-more-user">
                <Avatar
                  id={state.ownId}
                  name={ownMember?.nickname ?? state.nickname}
                  ownId={state.ownId}
                  avatarToken={avatarToken}
                  accountAvatar={account.avatarUrl}
                  size={42}
                  live={stream.sharing !== null}
                />
                <div className="sh-more-user-info">
                  <div className="sh-more-user-name">{ownMember?.nickname ?? state.nickname}</div>
                  <div className="sh-more-user-email">
                    {account.phase === 'signedIn' && account.email ? account.email : '游客身份'}
                  </div>
                </div>
              </div>

              <div className="sh-more-rows">
                <div className="sh-more-line">
                  <span className="sh-more-k">用户</span>
                  <span className="sh-more-v">
                    {online}
                    {maxClients != null ? ` / ${maxClients}` : ''}
                  </span>
                </div>
                <div className="sh-more-line">
                  <span className="sh-more-k">频道</span>
                  <span className="sh-more-v">{info?.channelsOnline ?? '—'}</span>
                </div>
                <div className="sh-more-line">
                  <span className="sh-more-k">运行时间</span>
                  <span className="sh-more-v">{uptimeSec != null ? fmtUptime(uptimeSec) : '—'}</span>
                </div>
                <div className="sh-more-line">
                  <span className="sh-more-k">创建于</span>
                  <span className="sh-more-v">{createdAt ?? '—'}</span>
                </div>
                <div className="sh-more-line">
                  <span className="sh-more-k">地址</span>
                  <span className="sh-more-v sh-more-addr-v" title={state.address}>
                    {state.address}
                  </span>
                  <Button className="sh-copy btn-semi" htmlType="button" onClick={() => void copyAddress()}>
                    复制
                  </Button>
                </div>
              </div>

              <div className="sh-more-ver">
                <span className="sh-more-ver-prompt">&gt;_</span>
                <span className="sh-more-ver-text">
                  {[info?.platform, (info?.version ?? '').replace(/\s*\[Build:[^\]]*\]\s*/, '')]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </span>
              </div>

              <Button className="sh-more-setting btn-semi" htmlType="button" onClick={openServerSettings}>
                <IconSetting size="small" />
                <span>服务器设置</span>
              </Button>

              <Button
                className="sh-leave btn-semi"
                htmlType="button"
                onClick={() => {
                  setMoreOpen(false);
                  onDisconnect();
                }}
              >
                <IconExit size="small" />
                <span>离开</span>
              </Button>
            </div>
          </>
        )}
      </aside>
  );
}
