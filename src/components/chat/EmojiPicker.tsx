import { Button } from "@douyinfe/semi-ui";
import { EMOJI_LIST } from "../../emoji";

interface Props { onClose: () => void; insertEmoji: (ch: string) => void; }

export default function EmojiPicker({ onClose, insertEmoji }: Props) {
  return (
    <>
              <div className="sh-emoji-backdrop" onClick={onClose} />
              <div className="sh-emoji-picker" role="dialog" aria-label="选择表情">
                {EMOJI_LIST.map((e) => (
                  <Button
                    key={e.name}
                    htmlType="button"
                    className="sh-emoji-item btn-semi"
                    title={`:${e.name}:`}
                    aria-label={e.name}
                    onClick={() => insertEmoji(e.char)}
                  >
                    {e.char}
                  </Button>
                ))}
              </div>
            </>
  );
}
