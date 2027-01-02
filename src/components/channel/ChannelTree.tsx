import { Button } from "@douyinfe/semi-ui";
import { IconPlus } from "@douyinfe/semi-icons";
import { type AccountState, type ChannelNode, type Member, type PersonDetails, type State, type WebLivePublisher } from "../../protocol";
import { IcInfo } from "../serverHomeIcons";
import ChannelItem from "./ChannelItem";



interface Props {
  openCreateChannel: (parent?: number) => void;
  visible: Array<{ channel: ChannelNode; depth: number; }>;
  state: State;
  collapsed: Set<number>;
  q: string;
  siblingChannels: Map<number, Array<ChannelNode>>;
  webLive: Array<WebLivePublisher>;
  tryJoin: (ch: ChannelNode) => void;
  toggleCollapse: (id: number) => void;
  chanMenuId: number | null;
  setChanMenuId: React.Dispatch<React.SetStateAction<number | null>>;
  openEditChannel: (ch: ChannelNode) => void;
  moveChannel: (channel: ChannelNode, dir: -1 | 1) => void;
  setDeleteTarget: React.Dispatch<React.SetStateAction<ChannelNode | null>>;
  connected: boolean;
  talkingIds: ReadonlySet<number>;
  ownTalking: boolean;
  stickySpeakingIds: ReadonlySet<number>;
  account: AccountState;
  avatarToken: string;
  personDetails: Record<number, PersonDetails> | undefined;
  volumes: Record<string, number> | undefined;
  onMemberVolume: ((member: Member, v: number) => void) | undefined;
  onPoke: ((clientId: number) => void) | undefined;
  onPerson: ((clientId: number) => void) | undefined;
  onWatch: ((clientId: number) => void) | undefined;
  memMenuId: number | null;
  setMemMenuId: React.Dispatch<React.SetStateAction<number | null>>;
  openMod: (member: Member, kind: "channel" | "server" | "ban") => void;
}

export default function ChannelTree({
  openCreateChannel,
  visible,
  state,
  collapsed,
  q,
  siblingChannels,
  webLive,
  tryJoin,
  toggleCollapse,
  chanMenuId,
  setChanMenuId,
  openEditChannel,
  moveChannel,
  setDeleteTarget,
  connected,
  talkingIds,
  ownTalking,
  stickySpeakingIds,
  account,
  avatarToken,
  personDetails,
  volumes,
  onMemberVolume,
  onPoke,
  onPerson,
  onWatch,
  memMenuId,
  setMemMenuId,
  openMod,
}: Props) {
  return (
    <div className="sh-rail-body">
          <div className="sh-section">
            <span>语音频道</span>
            <Button
              className="sh-sec-plus btn-semi"
              htmlType="button"
              title="新建频道"
              onClick={() => openCreateChannel()}
            >
              <IconPlus size="small" />
            </Button>
          </div>

          {visible.length === 0 && <div className="sh-empty">没有匹配的频道</div>}

          {visible.map(({ channel }) => (
              <ChannelItem key={channel.id}
                channel={channel}
                state={state}
                collapsed={collapsed}
                q={q}
                siblingChannels={siblingChannels}
                webLive={webLive}
                tryJoin={tryJoin}
                toggleCollapse={toggleCollapse}
                chanMenuId={chanMenuId}
                setChanMenuId={setChanMenuId}
                openCreateChannel={openCreateChannel}
                openEditChannel={openEditChannel}
                moveChannel={moveChannel}
                setDeleteTarget={setDeleteTarget}
                connected={connected}
                talkingIds={talkingIds}
                ownTalking={ownTalking}
                stickySpeakingIds={stickySpeakingIds}
                account={account}
                avatarToken={avatarToken}
                personDetails={personDetails}
                volumes={volumes}
                onMemberVolume={onMemberVolume}
                onPoke={onPoke}
                onPerson={onPerson}
                onWatch={onWatch}
                memMenuId={memMenuId}
                setMemMenuId={setMemMenuId}
                openMod={openMod}
              />
            ))}

          <div className="sh-spacer" />

          <div className="sh-tip">
            <IcInfo />
            <span className="sh-tip-desktop">双击频道即可进入</span>
            <span className="sh-tip-mobile">点击频道即可进入</span>
          </div>
        </div>
  );
}
