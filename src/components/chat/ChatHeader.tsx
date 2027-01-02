import { Button, Dropdown } from "@douyinfe/semi-ui";
import { IconUserGroup, IconFolder, IconChevronLeft, IconSetting, IconHistory } from "@douyinfe/semi-icons";
import { type StreamState } from "../../stream";
import { type AccountState, type ChannelNode, type Member } from "../../protocol";
import { IcMonitor } from "../serverHomeIcons";

interface Props {
  setMobilePane: React.Dispatch<React.SetStateAction<"channels" | "chat">>;
  channelName: string;
  ownChannelNode: ChannelNode | null;
  liveInChannel: Array<Member>;
  channelDesc: string;
  onShareScreen: (() => void) | undefined;
  setLiveConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  stream: StreamState;
  onStopShare: (() => void) | undefined;
  setFilesOpen: React.Dispatch<React.SetStateAction<boolean>>;
  account: AccountState;
  friendsOpen: boolean;
  openFriends: () => void;
  eventsOpen: boolean;
  onRequestEvents: (() => void) | undefined;
  setEventsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  settingsOpen: boolean;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  openSettings: () => void;
}

export default function ChatHeader({
  setMobilePane,
  channelName,
  ownChannelNode,
  liveInChannel,
  channelDesc,
  onShareScreen,
  setLiveConfirmOpen,
  stream,
  onStopShare,
  setFilesOpen,
  account,
  friendsOpen,
  openFriends,
  eventsOpen,
  onRequestEvents,
  setEventsOpen,
  settingsOpen,
  setSettingsOpen,
  openSettings,
}: Props) {
  return (
    <header className="sh-chat-head">
          <Button
            className="sh-mobile-back btn-semi"
            htmlType="button"
            title="返回频道列表"
            aria-label="返回频道列表"
            onClick={() => setMobilePane('channels')}
          >
            <IconChevronLeft size="small" />
          </Button>
          <div className="sh-chat-title">
            <div className="sh-chat-title-row">
              <span className="sh-hash">#</span>
              <span className="sh-chat-name">{channelName}</span>
            </div>
            <div className="sh-chat-sub">
              {ownChannelNode ? ownChannelNode.clients.length : 0} 人在线
              {liveInChannel.length > 0
                ? ` · ${liveInChannel.length} 人正在直播（${liveInChannel.map((m) => m.nickname).join('、')}）`
                : ''}
              {channelDesc ? ` · ${channelDesc}` : ''}
            </div>
          </div>
          <div className="sh-chat-actions">
            <Dropdown
              trigger="click"
              position="bottomRight"
              menu={[
                { node: 'item' as const, name: '共享屏幕 - WebRTC（点对点）', onClick: () => onShareScreen?.() },
                {
                  node: 'item' as const,
                  name: '共享屏幕 - 网页直播',
                  onClick: () => setLiveConfirmOpen(true),
                },
                ...(stream.sharing !== null
                  ? [
                      {
                        node: 'item' as const,
                        name: '停止直播',
                        type: 'danger' as const,
                        onClick: () => onStopShare?.(),
                      },
                    ]
                  : []),
              ]}
            >
              <Button
                className={`sh-icon-btn${stream.sharing !== null ? ' is-live' : ''} btn-semi`}
                htmlType="button"
                title={stream.sharing !== null ? '直播中，点击管理' : '开始直播（共享屏幕）'}
                aria-pressed={stream.sharing !== null}
              >
                <IcMonitor />
              </Button>
            </Dropdown>
            <Button
              className="sh-icon-btn btn-semi"
              htmlType="button"
              title="频道文件"
              onClick={() => setFilesOpen(true)}
            >
              <IconFolder />
            </Button>
            {account.phase === 'signedIn' && (
              <Button
                className="sh-icon-btn btn-semi"
                htmlType="button"
                title="好友与云聊天"
                aria-pressed={friendsOpen}
                onClick={openFriends}
              >
                <IconUserGroup />
              </Button>
            )}
            <Button
              className="sh-icon-btn btn-semi"
              htmlType="button"
              title="服务器事件"
              aria-pressed={eventsOpen}
              onClick={() => {
                onRequestEvents?.();
                setEventsOpen((v) => !v);
              }}
            >
              <IconHistory />
            </Button>
            <Button
              className="sh-icon-btn btn-semi"
              htmlType="button"
              title="设置"
              aria-pressed={settingsOpen}
              onClick={() => (settingsOpen ? setSettingsOpen(false) : openSettings())}
            >
              <IconSetting />
            </Button>
          </div>
        </header>
  );
}
