import { SideSheet } from "@douyinfe/semi-ui";
import { type ServerEvent } from "../../protocol";

interface Props {
  eventsOpen: boolean;
  setEventsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  serverEvents: Array<ServerEvent>;
}

export default function ServerEvents({
  eventsOpen,
  setEventsOpen,
  serverEvents,
}: Props) {
  return (
    <SideSheet
        title="服务器事件"
        visible={eventsOpen}
        onCancel={() => setEventsOpen(false)}
        width={380}
        placement="right"
        className="files-sheet"
      >
        <div className="files-body sh-events">
          {serverEvents.length === 0 ? (
            <div className="sh-events-empty">还没有事件。有人进入服务器、离开或切换频道时会显示在这里。</div>
          ) : (
            [...serverEvents].reverse().map((e, i) => {
              const leaveLabel: Record<number, string> = { 3: '连接丢失', 5: '被踢出', 6: '被封禁', 8: 'leaving' };
              let text: string;
              if (e.ev === 'enter') text = `已连接到 ${e.channel || '服务器'}`;
              else if (e.ev === 'move') text = `已切换到 ${e.to || '频道'}`;
              else {
                const r = e.reason != null ? leaveLabel[e.reason] : '';
                text = `已断开连接${r ? ` (${r})` : ''}`;
              }
              return (
                <div className={`sh-ev-row is-${e.ev}`} key={`${e.time}-${i}`}>
                  <span className="sh-ev-bar" />
                  <span className="sh-ev-text">
                    <b>{e.name}</b> {text}
                  </span>
                  <span className="sh-ev-time">
                    {new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false })}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </SideSheet>
  );
}
