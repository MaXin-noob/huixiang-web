import { useEffect, useRef, useState } from 'react';
import { Button, SideSheet, Spin, TextArea, Avatar as SemiAvatar } from '@douyinfe/semi-ui';
import { IconClose, IconRefresh } from '@douyinfe/semi-icons';
import type {
  AccountState,
  ChatLine,
  CloudChat,
  CloudState,
  ContactsMessage,
  Friend,
  Member,
} from '../../protocol';
import { avatarSources } from '../../ui';
import { gatewayUrl } from '../../gatewayOrigin';
import './friends-wechat.css';

interface Props {
  connected: boolean;
  open: boolean;
  onClose: () => void;
  friends: ContactsMessage;
  account: AccountState;
  cloud: CloudState;
  chat: CloudChat | null;
  notice: string | null;
  /** 好友的 TS 身份 UID → 本服务器上的 clientId（在线才有）。 */
  onlineUids: Map<string, number>;
  /** 昵称兜底：好友 identifier 万一和 UID 对不上时用。 */
  onlineByName: Map<string, number>;
  /** clientId → 服务器成员，用来取在线好友的服务器 / myTeamSpeak 头像。 */
  memberById: Map<number, Member>;
  avatarToken: string;
  accountAvatar: string;
  /** 服务器聊天的实时行，用来筛出和某个人的私聊。 */
  serverLines: ChatLine[];
  ownId: number;
  /** 给本服务器上的某个人发私聊（官方客户端认的服务器文本消息）。 */
  onSendServer: (clientId: number, text: string) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onOpenFriend: (friend: Friend) => void;
  onSend: (roomId: string, text: string) => void;
  onHistory: (roomId: string) => void;
  onDismissNotice: () => void;
}

function initial(name: string): string {
  return (name || '?').trim().slice(0, 1).toUpperCase();
}

/** Round avatar: server/myTeamSpeak avatar (online) → Matrix thumbnail → name initial. */
function FriendAvatar({ matrixId, name, src }: { matrixId?: string; name: string; src?: string }) {
  const [broken, setBroken] = useState(false);
  const [brokenMatrix, setBrokenMatrix] = useState(false);
  const matrixUrl = matrixId ? gatewayUrl(`/cloud-avatar/${encodeURIComponent(matrixId)}`) : '';
  const imageSrc = src && !broken ? src : matrixUrl && !brokenMatrix ? matrixUrl : undefined;
  return (
    <SemiAvatar
      className="friend-avatar"
      shape="circle"
      src={imageSrc}
      alt=""
      onError={() => {
        if (imageSrc === src) setBroken(true);
        else setBrokenMatrix(true);
      }}
    >
      {initial(name)}
    </SemiAvatar>
  );
}

function clock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 微信风格的底部输入区：工具栏图标 + 多行输入 + 发送按钮。 */
function Composer({
  connected,
  value,
  onChange,
  onSend,
}: {
  connected: boolean;
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
}) {
  return (
    <div className="wx-compose">
      <div className="wx-input-row">
        <TextArea
          className="wx-input"
          value={value}
          rows={1}
          borderless
          onChange={(next) => onChange(next)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder="发消息…"
        />
        <Button htmlType="button" className="wx-send btn-semi" onClick={onSend} disabled={!connected || !value.trim()}>
          发送
        </Button>
      </div>
    </div>
  );
}

/**
 * 好友抽屉（微信风格）：左侧会话列表 + 右侧聊天区。
 *
 * 两条路自动选：
 * - 对方正连在**当前服务器**上 → 走 TeamSpeak 服务器的私聊（sendtextmessage targetmode=1），
 *   官方 TS5/TS6 客户端收得到、也显示得出来；
 * - 对方不在本服务器 → 退回 myTeamSpeak 云聊天（Matrix），跨服务器也能聊。
 *
 * 好友列表来自 myTS 联系人，所以入口仍要求登录 myTeamSpeak。
 */
export default function FriendsPanel({
  connected,
  open,
  onClose,
  friends,
  account,
  cloud,
  chat,
  notice,
  onlineUids,
  onlineByName,
  memberById,
  avatarToken,
  accountAvatar,
  serverLines,
  ownId,
  onSendServer,
  onConnect,
  onDisconnect,
  onOpenFriend,
  onSend,
  onHistory,
  onDismissNotice,
}: Props) {
  const [selected, setSelected] = useState<Friend | null>(null);
  const [pending, setPending] = useState<Friend | null>(null);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  const onlineOf = (f: Friend): number | undefined =>
    onlineUids.get(f.id) ?? onlineByName.get(f.name);

  // 在线好友用服务器 / myTeamSpeak 头像（TS5 里看到的那张）；离线再退回 Matrix 头像。
  const avatarSrcOf = (f: Friend | null | undefined): string | undefined => {
    if (!f) return undefined;
    const cid = onlineOf(f);
    if (cid == null) return undefined;
    const m = memberById.get(cid);
    return m ? avatarSources(m, ownId, accountAvatar, avatarToken)[0] : undefined;
  };

  // 连上云端之后，把之前点了的离线好友真正打开
  useEffect(() => {
    if (cloud.connected && pending) {
      onOpenFriend(pending);
      setPending(null);
    }
  }, [cloud.connected, pending, onOpenFriend]);

  const viewing = selected && chat && chat.roomId && chat.friendId === selected.id ? chat : null;
  const onlineId = selected ? onlineOf(selected) : undefined;
  const serverMode = !!(selected && onlineId != null);
  const selectedUid = selected
    ? onlineUids.has(selected.id)
      ? selected.id
      : Array.from(onlineUids.entries()).find(([, cid]) => cid === onlineId)?.[0]
    : undefined;
  const serverMsgs = selected
    ? serverLines.filter((l) => {
        if (l.mode !== 1) return false;
        if (l.peerUid && selectedUid && l.peerUid === selectedUid) return true;
        if (l.peerUid && l.peerUid === selected.id) return true;
        if (l.peerName && l.peerName === selected.name) return true;
        if (onlineId != null && (l.from === onlineId || (l.from === ownId && l.channel === onlineId))) return true;
        return false;
      })
    : [];

  // 进来新消息就滚到底
  const messageCount = serverMode ? serverMsgs.length : chat?.messages.length ?? 0;
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, chat?.roomId, selected?.id]);

  if (!open) return null;

  const signedIn = account.phase === 'signedIn';

  const pick = (f: Friend) => {
    setSelected(f);
    onDismissNotice();
    if (onlineOf(f) != null) return; // 服务器私聊，不用连云端
    if (cloud.connected) onOpenFriend(f);
    else {
      setPending(f);
      if (cloud.phase !== 'connecting') onConnect();
    }
  };

  const submit = () => {
    const text = draft.trim();
    if (!connected || !text) return;
    if (serverMode && onlineId != null) {
      onSendServer(onlineId, text);
      setDraft('');
      return;
    }
    if (viewing && viewing.roomId) {
      onSend(viewing.roomId, text);
      setDraft('');
    }
  };

  const chatTitle = selected?.name || viewing?.name || '';
  const ownTitle = account.username || '我';
  const ownAvatar = <FriendAvatar name={ownTitle} src={accountAvatar || undefined} />;
  const peerAvatar = selected ? (
    <FriendAvatar matrixId={selected.matrixId} name={chatTitle} src={avatarSrcOf(selected)} />
  ) : null;

  return (
    <SideSheet
      visible={open}
      onCancel={onClose}
      placement="right"
      width="50vw"
      className="friends-sheet"
      headerStyle={{ display: 'none' }}
      bodyStyle={{ padding: 0, height: '100%', overflow: 'hidden' }}
    >
      <div className="friends-drawer wx" role="dialog" aria-label="好友">
        {/* 左：会话列表 */}
        <div className="wx-sidebar">
          <div className="wx-sidebar-head">
            <span className="friends-title">好友</span>
            <Button htmlType="button" className="icon-btn btn-semi" title="关闭" onClick={onClose}>
              <IconClose size="small" />
            </Button>
          </div>

          {!signedIn ? (
            <div className="friends-empty">登录 myTeamSpeak 后即可使用好友聊天。</div>
          ) : (
            <>
              {cloud.phase === 'connecting' && (
                <div className="friends-status">
                  <Spin size="small" /> 正在连接云端聊天…
                </div>
              )}
              {cloud.phase === 'error' && (
                <div className="friends-status friends-status-error">
                  <span>{cloud.errorText || '云端聊天连接失败'}</span>
                  <Button htmlType="button" className="friends-retry btn-semi" onClick={onConnect}>
                    重试
                  </Button>
                </div>
              )}
              {notice && cloud.phase !== 'connecting' && (
                <div className="friends-notice">
                  {notice}
                  <Button htmlType="button" className="friends-notice-x btn-semi" onClick={onDismissNotice}>
                    <IconClose size="small" />
                  </Button>
                </div>
              )}
              {friends.loading && friends.items.length === 0 ? (
                <div className="friends-status">
                  <Spin size="small" /> 正在加载好友…
                </div>
              ) : friends.items.length === 0 ? (
                <div className="friends-empty">
                  {friends.error ? friends.error : '还没有好友。在 myTeamSpeak 里加了好友就会出现在这里。'}
                </div>
              ) : (
                <div className="friends-list">
                  {friends.items.map((f) => {
                    const online = onlineOf(f) != null;
                    return (
                      <Button
                        key={f.id}
                        htmlType="button"
                        className={`friend-row${selected?.id === f.id ? ' is-active' : ''} btn-semi`}
                        onClick={() => pick(f)}
                      >
                        <FriendAvatar matrixId={f.matrixId} name={f.name} src={avatarSrcOf(f)} />
                        <span className="friend-text">
                          <span className="friend-name">{f.name}</span>
                          {f.subtitle && <span className="friend-sub">{f.subtitle}</span>}
                        </span>
                        <span className={`friend-online${online ? ' is-on' : ''}`}>
                          {online ? '在线' : '云聊天'}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              )}
              {cloud.connected && friends.items.length > 0 && (
                <Button htmlType="button" className="friends-disconnect btn-semi" onClick={onDisconnect}>
                  断开云端聊天
                </Button>
              )}
            </>
          )}
        </div>

        {/* 右：聊天区 */}
        <div className="wx-chat">
          {!selected ? (
            <div className="wx-chat-placeholder">选择一个好友开始聊天</div>
          ) : (
            <>
              <div className="friends-chat-head">
                {peerAvatar}
                <span className="friends-chat-name">{chatTitle}</span>
                <span className="friends-chat-mode">
                  {serverMode ? '在线 · 服务器私聊' : viewing ? '不在本服务器 · 云聊天' : ''}
                </span>
                <span className="wx-chat-head-spacer" />
                {viewing && !serverMode && (
                  <Button
                    htmlType="button"
                    className="icon-btn btn-semi"
                    title="刷新"
                    onClick={() => viewing.roomId && onHistory(viewing.roomId)}
                  >
                    <IconRefresh size="small" />
                  </Button>
                )}
              </div>

              {serverMode ? (
                <>
                  <div className="friends-messages" ref={listRef}>
                    {serverMsgs.length === 0 && (
                      <div className="friends-chat-empty">还没有消息，打个招呼吧</div>
                    )}
                    {serverMsgs.map((l, i) => {
                      const mine = l.mine ?? l.from === ownId;
                      return (
                        <div key={`${l.time}-${i}`} className={`wx-msg${mine ? ' is-mine' : ''}`}>
                          {mine ? ownAvatar : peerAvatar}
                          <div className="wx-msg-body">
                            <div className="wx-msg-name">{mine ? '' : chatTitle}</div>
                            <div className="wx-bubble">{l.text}</div>
                            <div className="wx-msg-time">{clock(l.time)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <Composer connected={connected} value={draft} onChange={setDraft} onSend={submit} />
                </>
              ) : viewing ? (
                <>
                  <div className="friends-messages" ref={listRef}>
                    {viewing.more && (
                      <Button
                        htmlType="button"
                        className="friends-more btn-semi"
                        onClick={() => viewing.roomId && onHistory(viewing.roomId)}
                      >
                        加载更早的消息
                      </Button>
                    )}
                    {viewing.messages.length === 0 && (
                      <div className="friends-chat-empty">还没有消息，打个招呼吧</div>
                    )}
                    {viewing.messages.map((m) => {
                      const mine = m.sender === cloud.userId;
                      return (
                        <div key={m.id} className={`wx-msg${mine ? ' is-mine' : ''}`}>
                          {mine ? ownAvatar : peerAvatar}
                          <div className="wx-msg-body">
                            <div className="wx-msg-name">{mine ? '' : chatTitle}</div>
                            <div className="wx-bubble">{m.body}</div>
                            <div className="wx-msg-time">{clock(m.time)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {notice && <div className="friends-notice">{notice}</div>}
                  {viewing.encrypted ? (
                    <div className="friends-locked">这是端到端加密会话，网页版暂不支持收发。</div>
                  ) : (
                    <Composer connected={connected} value={draft} onChange={setDraft} onSend={submit} />
                  )}
                </>
              ) : (
                <div className="friends-body">
                  <div className="friends-status">
                    <Spin size="small" /> 正在打开与 {chatTitle} 的会话…
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </SideSheet>
  );
}
