import type { State } from "../../protocol";
import type { StreamState } from "../../stream";
import StreamPanel from "../voice/StreamPanel";
import { findMember } from "../../protocol";
import ChatHeader from "./ChatHeader";
import LiveConfirmDialog from "../voice/LiveConfirmDialog";
import MessageList from "./MessageList";
import ChatComposer from "./ChatComposer";


interface Props {
  stream: StreamState;
  onStopShare: (() => void) | undefined;
  state: State;
  onStopWatch: (() => void) | undefined;
  onVolcMount: ((el: HTMLElement | null) => void) | undefined;
  chatHeaderProps: React.ComponentProps<typeof ChatHeader>;
  liveConfirmDialogProps: React.ComponentProps<typeof LiveConfirmDialog>;
  messageListProps: React.ComponentProps<typeof MessageList>;
  chatComposerProps: React.ComponentProps<typeof ChatComposer>;
}

export default function ChatPanel({
  stream,
  onStopShare,
  state,
  onStopWatch,
  onVolcMount,
  chatHeaderProps,
  liveConfirmDialogProps,
  messageListProps,
  chatComposerProps,
}: Props) {
  return (
    <main className="sh-chat">
        <ChatHeader {...chatHeaderProps} />

        <LiveConfirmDialog {...liveConfirmDialogProps} />

        {(stream.watching > 0 || stream.sharing !== null) && (
          <StreamPanel
            stream={stream}
            streamerName={
              stream.watching > 0
                ? findMember(state.tree, stream.watching)?.nickname || `#${stream.watching}`
                : ''
            }
            ownName={state.nickname}
            onStopShare={() => onStopShare?.()}
            onStopWatch={() => onStopWatch?.()}
            onVolcMount={onVolcMount}
          />
        )}

        <MessageList {...messageListProps} />

        <ChatComposer {...chatComposerProps} />
      </main>
  );
}
