import { IconFile } from "@douyinfe/semi-icons";
import type { ChatLine } from "../../protocol";
import { convertShortcodes, isEmojiOnly } from "../../emoji";
import ChatAttachment from "./ChatAttachment";
import { parseAttachment, parseChannelPicture, parseMyTsFile } from "../../chatAttach";
import { formatBytes } from "../../files";

interface Props { line: ChatLine; fileToken: string; defaultContent: React.ReactNode; }

export default function MessageItem({ line, fileToken, defaultContent }: Props) {
  // 带附件标记的消息交给专门的组件渲染（图片给预览，文件给卡片）。
  // ①本应用的 [[hf:]] 标记；②TeamSpeak 官方频道图片 [img]ts3image://…[/img]。
  const hf = parseAttachment(line.text);
  const att = hf.att ?? parseChannelPicture(line.text).att;
  if (att) return <ChatAttachment att={att} token={fileToken} />;
  // ③官方客户端经 myTeamSpeak 云发来的文件：至少显示成卡片，别让原始 JSON 露出来。
  const myts = parseMyTsFile(line.text);
  if (myts) {
    return (
      <div className="sh-attach-file sh-myts-file">
        <span className="sh-attach-ico">
          <IconFile size="large" />
        </span>
        <span className="sh-attach-info">
          <span className="sh-attach-name" title={myts.name}>
            {myts.name}
          </span>
          <span className="sh-attach-size">
            {formatBytes(myts.size)} · 来自 TeamSpeak 客户端
            {myts.isImage ? '（myTeamSpeak 云图片，暂不支持在网页预览）' : ''}
          </span>
        </span>
      </div>
    );
  }
  const text = convertShortcodes(line.text);
  // 纯表情消息（1~3 个 emoji）按大号渲染，其余沿用默认（Markdown）渲染。
  if (isEmojiOnly(text)) {
    return <div className="sh-msg-emoji">{text.trim()}</div>;
  }
  return defaultContent;
}
