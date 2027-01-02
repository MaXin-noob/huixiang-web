import { AIChatDialogue } from "@douyinfe/semi-ui";
import { findMember, type AccountState, type ChatLine, type State, type WebLivePublisher } from "../../protocol";
import { convertShortcodes } from "../../emoji";
import MessageItem from "./MessageItem";
import { Avatar } from "../MemberAvatar";
import { fmtTime } from "../serverHomeFormat";
import { useEffect, useMemo, useRef } from "react";


/** AIChatDialogue 的角色元数据：聊天记录里所有成员都按 user 角色渲染。 */
const AI_ROLE_CONFIG = {
  user: { name: '成员', color: 'grey' },
  assistant: { name: '回响', color: 'blue' },
  system: { name: '系统', color: 'grey' },
} as const;

interface Props {
  chatBusy: boolean;
  chat: Array<ChatLine>;
  state: State;
  avatarToken: string;
  account: AccountState;
  webLive: Array<WebLivePublisher>;
  fileToken: string;
  chatMore: boolean;
  onLoadMoreChat: () => void;
}

export default function MessageList({
  chatBusy,
  chat,
  state,
  avatarToken,
  account,
  webLive,
  fileToken,
  chatMore,
  onLoadMoreChat,
}: Props) {

  const listRef = useRef<HTMLDivElement | null>(null);

  const dlgRef = useRef<AIChatDialogue | null>(null);


  // 聊天记录 → AIChatDialogue 消息；id 同时用于反查原始 ChatLine（头像/昵称/时间/直播态）。
  const aiChats = useMemo(
    () =>
      chat.map((line, i) => ({
        id: `${line.time}-${line.from}-${i}`,
        role: 'user',
        name: line.name,
        content: convertShortcodes(line.text),
        createdAt: line.time * 1000,
      })),
    [chat],
  );

  const aiLineById = useMemo(() => {
    const m = new Map<string, ChatLine>();
    chat.forEach((line, i) => m.set(`${line.time}-${line.from}-${i}`, line));
    return m;
  }, [chat]);


  // 新消息自动滚到底。AIChatDialogue 会在内容完成二次布局之前就滚动：
  // 最后一条消息的标题行、气泡高度稍后才补上，导致底部露出一截、被输入框挡住，
  // 必须手动滚一下才能看全。这里在挂载/新消息后先强制贴底，再在随后的几帧、
  // 短延时以及滚动容器/内容尺寸变化时继续补滚，等异步布局稳定后仍精确贴底。
  useEffect(() => {
    const scroller = () => dlgRef.current?.containerRef.current ?? listRef.current ?? null;
    // force=false 时只在用户原本就贴着底部（<48px）时才跟随，避免用户手动往回翻时被拽回底部。
    const pin = (force: boolean) => {
      const el = scroller();
      if (!el) return;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      if (force || nearBottom) el.scrollTop = el.scrollHeight;
    };
    pin(true);
    const timers = [0, 30, 80, 160, 320, 600].map((d) => window.setTimeout(() => pin(true), d));
    // 用 rAF 连续贴底约 400ms，覆盖 Semi 内部二次布局与图片异步撑高的时序。
    let raf = 0;
    const start = performance.now();
    const tick = () => {
      pin(true);
      if (performance.now() - start < 400) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    // 内容高度晚到时（图片加载完、字体替换）若仍贴底就继续跟随。
    let ro: ResizeObserver | undefined;
    const el = scroller();
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => pin(false));
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      if (raf) window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [chat.length]);


  // AIChatDialogue 的列表滚动到顶部时继续加载更早的消息
  useEffect(() => {
    const el = dlgRef.current?.containerRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollTop < 40 && chatMore && !chatBusy) onLoadMoreChat();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [chat.length, chatMore, chatBusy, onLoadMoreChat]);

  return (
    <div className="sh-messages sh-ai-messages">
          {chatBusy && <div className="sh-more-hint">加载更早的消息…</div>}
          {chat.length === 0 ? (
            <div className="sh-chat-empty">还没有消息，来打个招呼吧。</div>
          ) : (
            <>
              <div className="sh-day-divider">
                <span>今天</span>
              </div>
              <div className="sh-ai-fill">
                <AIChatDialogue
                  ref={dlgRef}
                  className="sh-aidialogue"
                  align="leftAlign"
                  mode="bubble"
                  chats={aiChats}
                  roleConfig={AI_ROLE_CONFIG}
                  showReset={false}
                  dialogueRenderConfig={{
                    renderDialogueAvatar: ({ message }) => {
                      const line = message ? aiLineById.get(String(message.id)) : undefined;
                      if (!line) return null;
                      return (
                        <Avatar
                          id={line.from}
                          name={line.name}
                          avatar={line.avatar}
                          myTeamSpeakAvatar={line.myTeamSpeakAvatar}
                          ownId={state.ownId}
                          avatarToken={avatarToken}
                          accountAvatar={account.avatarUrl}
                          size={40}
                          live={!!findMember(state.tree, line.from)?.streaming || webLive.some((p) => p.from === line.from)}
                        />
                      );
                    },
                    renderDialogueTitle: ({ message, defaultTitle }) => {
                      const line = message ? aiLineById.get(String(message.id)) : undefined;
                      if (!line) return defaultTitle;
                      return (
                        <div className="sh-ai-title">
                          <span className="sh-msg-name">{line.name}</span>
                          {line.mine && <span className="sh-badge-me">我</span>}
                          <span className="sh-msg-time">{fmtTime(line.time)}</span>
                        </div>
                      );
                    },
                    renderDialogueContent: ({ message, defaultContent }) => {
                      const line = message ? aiLineById.get(String(message.id)) : undefined;
                      if (!line) return defaultContent;
                      return <MessageItem line={line} fileToken={fileToken} defaultContent={defaultContent} />;
                    },
                    renderDialogueAction: () => null,
                  }}
                />
              </div>
            </>
          )}
        </div>
  );
}
