import { useRef, useState, type ChangeEvent } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { confirmDanger } from "../../feedback";
import { type Member, type State } from "../../protocol";

interface Deps {
  ownMember: Member | null;
  state: State;
  awayMessage: string;
  onRename: ((name: string) => void) | undefined;
  onSetAwayMessage: ((message: string) => void) | undefined;
  onAvatarChange: ((file: File) => void | Promise<void>) | undefined;
  onAvatarRemove: (() => void | Promise<void>) | undefined;
}

export function useProfileSettings({
  ownMember,
  state,
  awayMessage,
  onRename,
  onSetAwayMessage,
  onAvatarChange,
  onAvatarRemove,
}: Deps) {

  const [settingsOpen, setSettingsOpen] = useState(false);

  const [nicknameDraft, setNicknameDraft] = useState('');

  const [awayMsgDraft, setAwayMsgDraft] = useState('');

  /** TeamSpeak 昵称上限 30 个字符。 */
  const NICKNAME_MAX = 30;

  // 设置页里的账号头像：隐藏的文件选择框、上传/删除进行中的标志（防重复点击）。
  const avatarFileRef = useRef<HTMLInputElement | null>(null);

  const [avatarBusy, setAvatarBusy] = useState(false);


  // 设置页打开时把当前昵称带进输入框；保存后发给网关改服务器昵称。
  const openSettings = () => {
    setNicknameDraft(ownMember?.nickname ?? state.nickname ?? '');
    setAwayMsgDraft(awayMessage);
    setSettingsOpen(true);
  };


  const saveNickname = () => {
    const name = nicknameDraft.trim();
    if (!name) return Toast.warning('昵称不能为空');
    if (name.length > NICKNAME_MAX) return Toast.warning(`昵称最多 ${NICKNAME_MAX} 个字符`);
    if (name === (ownMember?.nickname ?? state.nickname ?? '')) return;
    onRename?.(name);
    Toast.success('已提交名称修改');
  };

  const saveAwayMessage = () => {
    onSetAwayMessage?.(awayMsgDraft.trim());
    Toast.success('已保存离开消息');
  };


  // 设置页「个人资料」：点头像区的按钮触发隐藏的 file input；选中图片后交给上层压图上传。
  const pickAvatar = () => avatarFileRef.current?.click();

  const onAvatarFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // 清空，允许再次选择同一张图
    if (!file) return;
    setAvatarBusy(true);
    try {
      await onAvatarChange?.(file);
    } finally {
      setAvatarBusy(false);
    }
  };

  const confirmRemoveAvatar = () => {
    confirmDanger({
      title: '删除账号头像',
      content: '删除后将以昵称首字母显示，确定删除吗？',
      okText: '删除',
      onOk: async () => {
        setAvatarBusy(true);
        try {
          await onAvatarRemove?.();
        } finally {
          setAvatarBusy(false);
        }
      },
    });
  };
  return {
    settingsOpen,
    avatarFileRef,
    avatarBusy,
    nicknameDraft,
    setNicknameDraft,
    saveNickname,
    awayMsgDraft,
    setAwayMsgDraft,
    saveAwayMessage,
    onAvatarFile,
    pickAvatar,
    confirmRemoveAvatar,
    setSettingsOpen,
    openSettings,
  };
}
