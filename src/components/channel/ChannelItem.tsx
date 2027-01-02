import { Button, Dropdown, Toast } from "@douyinfe/semi-ui";
import { showError } from "../../feedback";
import { IconMore, IconEdit, IconDelete, IconCopy, IconPlus, IconChevronDown, IconChevronUp, IconChevronRight, IconLock } from "@douyinfe/semi-icons";
import { type AccountState, type ChannelNode, type Member, type PersonDetails, type State, type WebLivePublisher } from "../../protocol";
import ChannelIcon from "./ChannelIcon";
import { IcVoice } from "../serverHomeIcons";
import MemberRow from "./MemberRow";

interface Props {
  channel: ChannelNode;
  state: State;
  collapsed: Set<number>;
  q: string;
  siblingChannels: Map<number, Array<ChannelNode>>;
  webLive: Array<WebLivePublisher>;
  tryJoin: (ch: ChannelNode) => void;
  toggleCollapse: (id: number) => void;
  chanMenuId: number | null;
  setChanMenuId: React.Dispatch<React.SetStateAction<number | null>>;
  openCreateChannel: (parent?: number) => void;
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

export default function ChannelItem({
  channel,
  state,
  collapsed,
  q,
  siblingChannels,
  webLive,
  tryJoin,
  toggleCollapse,
  chanMenuId,
  setChanMenuId,
  openCreateChannel,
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
            if (channel.spacer) {
              return (
                <div className="sh-spacer-row" key={channel.id}>
                  {channel.name}
                </div>
              );
            }
            const selected = channel.id === state.ownChannel;
            const hasClients = channel.clients.length > 0;
            const isCollapsed = collapsed.has(channel.id);
            const members = q
              ? channel.clients.filter((m) => m.nickname.toLowerCase().includes(q))
              : channel.clients;
            const sibs = siblingChannels.get(channel.parent) ?? [];
            const chanPos = sibs.findIndex((c) => c.id === channel.id);
            const canMoveUp = chanPos > 0;
            const canMoveDown = chanPos >= 0 && chanPos < sibs.length - 1;
            const liveMembers = channel.clients.filter(
              (m) => m.streaming || webLive.some((p) => p.from === m.id),
            );
            return (
              <div key={channel.id}>
                <Button
                  className={`sh-chan${selected ? ' selected' : ''} btn-semi`}
                  htmlType="button"
                  title={selected ? '当前所在频道' : '双击进入频道'}
                  onDoubleClick={() => tryJoin(channel)}
                  onClick={() => {
                    if (window.matchMedia('(max-width: 767px)').matches) tryJoin(channel);
                  }}
                >
                  <span
                    className={`sh-chan-chevron${hasClients ? '' : ' empty'}`}
                    onClick={(e) => {
                      if (!hasClients) return;
                      e.stopPropagation();
                      toggleCollapse(channel.id);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {hasClients && (isCollapsed ? <IconChevronRight size="small" /> : <IconChevronDown size="small" />)}
                  </span>
                  <span className="sh-chan-icon">
                    {channel.iconId && channel.iconId > 0 ? (
                      <ChannelIcon iconId={channel.iconId} token={state.avatarToken ?? ''} />
                    ) : (
                      <IcVoice />
                    )}
                  </span>
                  <span className="sh-chan-name">{channel.display || channel.name}</span>
                  {channel.password && (
                    <span className="sh-chan-lock">
                      <IconLock size="small" />
                    </span>
                  )}
                  {liveMembers.length > 0 && (
                    <span className="sh-chan-live">
                      <span className="sh-live-dot" />
                      {liveMembers.length > 1 ? `${liveMembers.length} 人直播` : '直播中'}
                    </span>
                  )}
                  <Dropdown
                    trigger="click"
                    position="bottomRight"
                    spacing={6}
                    stopPropagation
                    visible={chanMenuId === channel.id}
                    onVisibleChange={(v) => setChanMenuId(v ? channel.id : null)}
                    render={
                      <Dropdown.Menu className="sh-chan-dd">
                        <Dropdown.Item icon={<IconPlus />} onClick={() => { setChanMenuId(null); openCreateChannel(channel.id); }}>
                          <span className="sh-dd-label">新建子频道</span>
                        </Dropdown.Item>
                        <Dropdown.Item icon={<IconEdit />} onClick={() => { setChanMenuId(null); openEditChannel(channel); }}>
                          <span className="sh-dd-label">编辑频道</span>
                        </Dropdown.Item>
                        <Dropdown.Item icon={<IconChevronUp />} disabled={!canMoveUp} onClick={() => { setChanMenuId(null); moveChannel(channel, -1); }}>
                          <span className="sh-dd-label">上移</span>
                        </Dropdown.Item>
                        <Dropdown.Item icon={<IconChevronDown />} disabled={!canMoveDown} onClick={() => { setChanMenuId(null); moveChannel(channel, 1); }}>
                          <span className="sh-dd-label">下移</span>
                        </Dropdown.Item>
                        <Dropdown.Divider />
                        <Dropdown.Item
                          icon={<IconCopy />}
                          onClick={() => {
                            setChanMenuId(null);
                            void navigator.clipboard
                              ?.writeText(String(channel.id))
                              .then(() => Toast.success('已复制频道 ID'))
                              .catch(() => showError('复制失败'));
                          }}
                        >
                          <span className="sh-dd-label">复制频道 ID</span>
                        </Dropdown.Item>
                        <Dropdown.Divider />
                        <Dropdown.Item type="danger" icon={<IconDelete />} onClick={() => { setChanMenuId(null); setDeleteTarget(channel); }}>
                          <span className="sh-dd-label">删除频道</span>
                        </Dropdown.Item>
                      </Dropdown.Menu>
                    }
                  >
                    <span
                      className="sh-chan-more"
                      title="频道管理"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <IconMore size="small" />
                    </span>
                  </Dropdown>
                </Button>

                {hasClients &&
                  !isCollapsed &&
                  members.map((m) => (
              <MemberRow key={m.id}
                m={m}
                state={state}
                connected={connected}
                talkingIds={talkingIds}
                ownTalking={ownTalking}
                stickySpeakingIds={stickySpeakingIds}
                webLive={webLive}
                channel={channel}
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
              </div>
            );
          }
