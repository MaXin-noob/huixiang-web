import EmojiPicker from "./EmojiPicker";
import { type ChangeEvent, type ClipboardEvent } from "react";
import { Button, TextArea } from "@douyinfe/semi-ui";
import { IcEmoji, IcClip, IcImage } from "../serverHomeIcons";
import { useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../../feedback";
import { type State } from "../../protocol";
import { convertShortcodes } from "../../emoji";
import { useTransferSignal } from "../files/useTransferSignal";
import { encodeAttachment, encodeChannelPicture, type ChatAttachmentInfo } from "../../chatAttach";
import { formatBytes, uploadFile } from "../../files";
import { toAsciiUploadName } from "../../uploadName";


interface Props {
  connected: boolean;
  channelName: string;
  recovering: boolean | undefined;
  state: State;
  onSay: (text: string) => boolean;
  fileToken: string;
}

export default function ChatComposer({
  connected,
  channelName,
  recovering,
  state,
  onSay,
  fileToken,
}: Props) {
  const transferSignal = useTransferSignal(fileToken, state.ownChannel);

  const [drafts, setDrafts] = useState<Record<number, string>>({});

  const draft = drafts[state.ownChannel] ?? '';

  const setDraft = (text: string) => setDrafts(prev => ({ ...prev, [state.ownChannel]: text }));

  const [attachBusy, setAttachBusy] = useState(false);

  const [emojiOpen, setEmojiOpen] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /** 同步锁：防止连点/连续粘贴在上传状态更新前并发上传多个附件。 */
  const attachSendingRef = useRef(false);


  /** 在光标处插入一个 emoji，并把焦点/光标落回原位置之后。 */
  const insertEmoji = (ch: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + ch + draft.slice(end);
    setDraft(next);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      const pos = start + ch.length;
      node.setSelectionRange(pos, pos);
    });
  };


  const send = () => {
    // 先把 `:blush:` 这类短码转成 emoji，再发送；纯空白不发送。
    const text = convertShortcodes(draft).trim();
    if (!text || !connected) return;
    if (onSay(text)) setDraft('');
    setEmojiOpen(false);
  };


  /** 选文件前先挡住不能传的情况，避免用户点了没反应。 */
  const pickAttachment = (kind: 'image' | 'file') => {
    if (!connected) {
      showError('还没连上服务器');
      return;
    }
    if (!fileToken) {
      showError('文件功能尚未就绪，请稍后重试');
      return;
    }
    (kind === 'image' ? imageInputRef : fileInputRef).current?.click();
  };


  /**
   * 上传一个文件到当前频道的文件区，再发一条带附件标记的消息。
   * 字节走 HTTP（和文件面板同一套端点、同一个会话令牌），文本走 say，别的客户端也能看到文件名。
   */
  const sendAttachment = async (file: File, kind: 'image' | 'file') => {
    if (attachSendingRef.current) {
      Toast.info('附件正在上传，请稍候');
      return;
    }
    if (!connected) {
      showError('还没连上服务器');
      return;
    }
    if (!fileToken) {
      showError('文件功能尚未就绪，请稍后重试');
      return;
    }
    const MAX_ATTACH = 100 * 1024 * 1024;
    if (file.size > MAX_ATTACH) {
      showError(`${file.name} 超过 100 MB，请换个小一点的文件`);
      return;
    }
    attachSendingRef.current = true;
    setAttachBusy(true);
    // 根目录下用时间戳前缀防重名；去掉路径分隔符等非法字符，免得网关拒绝。
    // 服务器不接受中文/非 ASCII 文件名（会报 file input/output error），先自动换成英文名。
    const stamp = Date.now().toString(36);
    const uploadName = toAsciiUploadName(file.name);
    const safe = uploadName.replace(/[\\/:*?"<>|]/g, '_') || 'file';
    const path = `/${stamp}-${safe}`;
    try {
      const signal = transferSignal.current;
      await uploadFile({ signal, token: fileToken, cid: state.ownChannel, path, file });
      const att: ChatAttachmentInfo = {
        cid: state.ownChannel,
        path,
        name: file.name,
        size: file.size,
        kind,
      };
      // 第一行给人看；图片用 TeamSpeak 官方频道图片 BBCode（官方客户端也能直接显示），
      // 其它文件仍用本应用自己的 [[hf:]] 标记（官方看得到一行说明，但不会显示文件）。
      const label = kind === 'image' ? '🖼️' : '📎';
      const stored = path.split('/').filter(Boolean).pop() || safe;
      const body =
        kind === 'image'
          ? `${label} ${file.name}（${formatBytes(file.size)}）\n${encodeChannelPicture(stored, state.ownChannel)}`
          : `${label} ${file.name}（${formatBytes(file.size)}）\n${encodeAttachment(att)}`;
      if (!signal?.aborted) onSay(body);
    } catch (e: unknown) {
      showError(`${file.name}：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      attachSendingRef.current = false;
      setAttachBusy(false);
    }
  };


  const onAttachmentPicked = (e: ChangeEvent<HTMLInputElement>, kind: 'image' | 'file') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void sendAttachment(file, kind);
  };


  /** 剪贴板图片的默认文件名（浏览器拿不到原文件名时用，保留图片真实 MIME 类型）。 */
  const clipboardImageName = (file: File): string => {
    if (file.name.trim()) return file.name;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const subtype = (file.type.split('/')[1] || 'png').split('+')[0];
    const ext = subtype === 'jpeg' ? 'jpg' : subtype;
    return `粘贴图片-${stamp}.${ext}`;
  };


  /** 聊天输入框粘贴：只接管剪贴板里的第一张图片，普通文本粘贴保持原行为。 */
  const onComposerPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const data = e.clipboardData;
    if (!data) return;
    let file: File | null = null;
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const picked = item.getAsFile();
      if (picked) {
        file = picked;
        break;
      }
    }
    if (!file) {
      file = Array.from(data.files ?? []).find((f) => f.type.startsWith('image/')) ?? null;
    }
    if (!file) return;
    // 剪贴板可能同时带 text/html 与图片：只要有图片就只走图片发送，不把内容粘进输入框。
    e.preventDefault();
    if (attachSendingRef.current) {
      Toast.info('附件正在上传，请稍候');
      return;
    }
    const named = file.name.trim()
      ? file
      : new File([file], clipboardImageName(file), { type: file.type, lastModified: Date.now() });
    void sendAttachment(named, 'image');
  };

  return (
    <div className="sh-composer">
          {emojiOpen && <EmojiPicker onClose={() => setEmojiOpen(false)} insertEmoji={insertEmoji} />}
          <div className="sh-composer-box">
            <TextArea
              ref={inputRef}
              className="sh-composer-input"
              value={draft}
              borderless
              onChange={(value) => setDraft(value)}
              onPaste={onComposerPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={connected ? `给 #${channelName} 发消息…` : recovering ? '断线期间可继续编辑草稿…' : '连接中…'}
              disabled={!connected && !recovering}
              rows={1}
            />
            <div className="sh-composer-tools">
              <Button
                className="sh-tool-btn btn-semi"
                htmlType="button"
                title="表情"
                aria-label="表情"
                aria-expanded={emojiOpen}
                onClick={() => setEmojiOpen((v) => !v)}
              >
                <IcEmoji />
              </Button>
              <Button
                className="sh-tool-btn btn-semi"
                htmlType="button"
                title="附件"
                aria-label="附件"
                disabled={!connected || attachBusy}
                onClick={() => pickAttachment('file')}
              >
                <IcClip />
              </Button>
              <Button
                className="sh-tool-btn btn-semi"
                htmlType="button"
                title="图片"
                aria-label="图片"
                disabled={!connected || attachBusy}
                onClick={() => pickAttachment('image')}
              >
                <IcImage />
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                style={{ display: 'none' }}
                onChange={(e) => onAttachmentPicked(e, 'file')}
              />
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => onAttachmentPicked(e, 'image')}
              />
              <span className="sh-composer-spacer" />
              <span className="sh-composer-hint">{recovering ? '仅编辑草稿' : attachBusy ? '上传中…' : 'Enter 发送 · Ctrl+V 粘贴图片'}</span>
              <Button className="sh-send-btn btn-semi" htmlType="button" onClick={send} disabled={!connected || !draft.trim()}>
                发送
              </Button>
            </div>
          </div>
        </div>
  );
}
