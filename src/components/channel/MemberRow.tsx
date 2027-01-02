import { Button, Dropdown, Popover } from "@douyinfe/semi-ui";
import { IconMore } from "@douyinfe/semi-icons";
import { memberKey, type AccountState, type ChannelNode, type Member, type PersonDetails, type State, type WebLivePublisher } from "../../protocol";
import UserCard from "./UserCard";
import { Avatar } from "../MemberAvatar";

interface Props {
  m: Member;
  state: State;
  connected: boolean;
  talkingIds: ReadonlySet<number>;
  ownTalking: boolean;
  stickySpeakingIds: ReadonlySet<number>;
  webLive: Array<WebLivePublisher>;
  channel: ChannelNode;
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

export default function MemberRow({
  m,
  state,
  connected,
  talkingIds,
  ownTalking,
  stickySpeakingIds,
  webLive,
  channel,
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
                    // 正在说话：别人靠网关的 talkingIds/m.talking，自己靠本地采集电平 ownTalking。
                    // 暂离（away）不算在说话，否则离开状态下说话仍会亮绿点；自己的状态以 state.away 为准。
                    const away = m.id === state.ownId ? state.away : m.away;
                    const speaking =
                      connected && !away &&
                      (m.talking || talkingIds.has(m.id) || (m.id === state.ownId && ownTalking));
                    // 绿点在说话结束后粘滞至少 0.5s；暂离时按原有规则立即不显示
                    const showDot = connected && !away && (speaking || stickySpeakingIds.has(m.id));
                    // 网页直播（LiveKit）不走 TS 的 streaming 字段，得单独看网关广播的名单
                    const liveHere = connected && (m.streaming || webLive.some((p) => p.from === m.id));
                    return (
                    <Popover
                      key={m.id}
                      trigger="hover"
                      position="right"
                      showArrow
                      content={
                        <UserCard
                          member={m}
                          live={liveHere}
                          channelName={channel.display || channel.name}
                          ownId={state.ownId}
                          accountAvatar={account.avatarUrl}
                          avatarToken={avatarToken}
                          details={personDetails?.[m.id]}
                          volume={volumes?.[memberKey(m)] ?? 1}
                          onVolume={(v) => onMemberVolume?.(m, v)}
                          onPoke={() => onPoke?.(m.id)}
                        />
                      }
                      onVisibleChange={(v) => {
                        if (v && !personDetails?.[m.id]) onPerson?.(m.id);
                      }}
                    >
                      <div className={`sh-member${speaking ? ' talking' : ''}${liveHere ? ' is-live' : ''}`}>
                        <Avatar
                          id={m.id}
                          name={m.nickname}
                          avatar={m.avatar}
                          myTeamSpeakAvatar={m.myTeamSpeakAvatar}
                          ownId={state.ownId}
                          avatarToken={avatarToken}
                          accountAvatar={account.avatarUrl}
                          size={22}
                        />
                        <span className="sh-member-name" title={m.nickname}>
                          {m.nickname}
                        </span>
                        {liveHere ? (
                          <Button
                            htmlType="button"
                            className="sh-member-live btn-semi"
                            onClick={(e) => {
                              e.stopPropagation();
                              onWatch?.(m.id);
                            }}
                            title="直播中，点击观看"
                          >
                            <span className="sh-live-dot" />
                            直播中
                          </Button>
                        ) : null}
                        {m.away ? (
                          <span className="sh-member-away" title={m.awayMessage || '离开'}>
                            离开
                          </span>
                        ) : null}
                        {liveHere ? (
                          // 直播中成员始终渲染一个固定宽度的绿点位（不说话时透明），
                          // 避免说话时绿点出现把「直播中」文字挤走。
                          <span className={`sh-member-dot${showDot ? '' : ' sh-member-dot-idle'}`} />
                        ) : showDot ? (
                          <span className="sh-member-dot" />
                        ) : null}
                        {m.id === state.ownId && (
                          // 自己那行没有「成员管理」按钮，补一个同宽的占位，保证说话绿点和别人对齐
                          <span className="sh-member-more sh-member-more-ghost" aria-hidden="true" />
                        )}
                        {m.id !== state.ownId && (
                          <Dropdown
                            trigger="click"
                            position="bottomRight"
                            spacing={4}
                            stopPropagation
                            visible={memMenuId === m.id}
                            onVisibleChange={(v) => setMemMenuId(v ? m.id : null)}
                            render={
                              <Dropdown.Menu className="sh-chan-dd">
                                <Dropdown.Item onClick={() => { setMemMenuId(null); openMod(m, 'channel'); }}>
                                  <span className="sh-dd-label">踢出频道</span>
                                </Dropdown.Item>
                                <Dropdown.Item onClick={() => { setMemMenuId(null); openMod(m, 'server'); }}>
                                  <span className="sh-dd-label">踢出服务器</span>
                                </Dropdown.Item>
                                <Dropdown.Divider />
                                <Dropdown.Item type="danger" onClick={() => { setMemMenuId(null); openMod(m, 'ban'); }}>
                                  <span className="sh-dd-label">封禁…</span>
                                </Dropdown.Item>
                              </Dropdown.Menu>
                            }
                          >
                            <span className="sh-member-more" title="成员管理" onClick={(e) => e.stopPropagation()}>
                              <IconMore size="small" />
                            </span>
                          </Dropdown>
                        )}
                      </div>
                    </Popover>
                    );
                  }
