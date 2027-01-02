import { useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../../feedback";
import { eachMember, flatten, type ChannelCreate, type ChannelNode, type ChannelPatch, type Member, type State } from "../../protocol";
import { useTransferSignal } from "../files/useTransferSignal";
import { uploadFile } from "../../files";
import { makeChannelIconPng } from "../../iconImage";
import { type ChanForm, defaultChanForm } from "./channelForm";

/** 说话绿点的粘滞时长：说话结束后，绿点至少保留这么久再隐藏。 */
const TALKING_DOT_STICKY_MS = 500;

/**
 * 把「正在说话」的成员集合转成绿点显示集合：说话结束后粘滞 stickyMs；
 * 粘滞期间再次说话会取消待隐藏并重新计时；不再满足显示条件（离开服务器 / 暂离）的 id 立即清理。
 */
function useStickySpeaking(
  liveIds: ReadonlySet<number>,
  eligibleIds: ReadonlySet<number>,
  stickyMs = TALKING_DOT_STICKY_MS,
): ReadonlySet<number> {
  const [visible, setVisible] = useState<Set<number>>(() => new Set());
  const prevLiveRef = useRef<ReadonlySet<number>>(new Set());
  const timersRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    const prev = prevLiveRef.current;

    // 刚停止说话的人：从这一刻起算粘滞，到点再隐藏
    for (const id of prev) {
      if (liveIds.has(id) || !eligibleIds.has(id) || timers.has(id)) continue;
      const timer = window.setTimeout(() => {
        timers.delete(id);
        setVisible((cur) => {
          if (!cur.has(id)) return cur;
          const next = new Set(cur);
          next.delete(id);
          return next;
        });
      }, stickyMs);
      timers.set(id, timer);
    }

    // 正在说话的人：取消尚未到期的隐藏计时，保持显示
    for (const id of liveIds) {
      const timer = timers.get(id);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timers.delete(id);
      }
    }

    // 已不满足显示条件（离开服务器 / 暂离）：立即清掉计时与显示，避免 clientId 复用串状态
    for (const [id, timer] of [...timers]) {
      if (eligibleIds.has(id)) continue;
      window.clearTimeout(timer);
      timers.delete(id);
    }

    setVisible((cur) => {
      const next = new Set(cur);
      let changed = false;
      for (const id of liveIds) {
        if (!eligibleIds.has(id) || next.has(id)) continue;
        next.add(id);
        changed = true;
      }
      for (const id of [...next]) {
        if (eligibleIds.has(id)) continue;
        next.delete(id);
        changed = true;
      }
      return changed ? next : cur;
    });

    prevLiveRef.current = new Set(liveIds);
  }, [liveIds, eligibleIds, stickyMs]);

  // 卸载时收掉所有待执行的隐藏计时
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      prevLiveRef.current = new Set();
    };
  }, []);

  return visible;
}

interface Deps {
  state: State;
  connected: boolean;
  talkingIds: ReadonlySet<number>;
  ownTalking: boolean;
  fileToken: string;
  setMobilePane: React.Dispatch<React.SetStateAction<"chat" | "channels">>;
  onJoinChannel: (cid: number, password?: string) => void;
  onCreateChannel: ((patch: ChannelCreate) => void) | undefined;
  onEditChannel: ((cid: number, patch: ChannelPatch) => void) | undefined;
  onDeleteChannel: ((cid: number) => void) | undefined;
  onKickFromChannel: ((member: Member, reason: string) => void) | undefined;
  onKickMember: ((member: Member, reason: string) => void) | undefined;
  onBanMember: ((member: Member, seconds: number, reason: string) => void) | undefined;
}

export function useChannelRail({
  state,
  connected,
  talkingIds,
  ownTalking,
  fileToken,
  setMobilePane,
  onJoinChannel,
  onCreateChannel,
  onEditChannel,
  onDeleteChannel,
  onKickFromChannel,
  onKickMember,
  onBanMember,
}: Deps) {


  // 说话绿点：实时 talking 仍用于成员行 talking 类名（客户端说话头像浮窗依赖它），
  // 只有绿点显隐额外做 0.5s 粘滞，不拖慢原有语音状态展示。
  const { liveSpeakingIds, dotEligibleIds } = useMemo(() => {
    const live = new Set<number>();
    const eligible = new Set<number>();
    eachMember(state.tree, (m) => {
      const away = m.id === state.ownId ? state.away : m.away;
      if (away || !connected) return;
      eligible.add(m.id);
      if (m.talking || talkingIds.has(m.id) || (m.id === state.ownId && ownTalking)) live.add(m.id);
    });
    return { liveSpeakingIds: live, dotEligibleIds: eligible };
  }, [state.tree, state.ownId, state.away, talkingIds, ownTalking, connected]);

  const stickySpeakingIds = useStickySpeaking(liveSpeakingIds, dotEligibleIds);


  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());

  const [searchOpen, setSearchOpen] = useState(false);

  const [query, setQuery] = useState('');

  const [pwChannel, setPwChannel] = useState<ChannelNode | null>(null);

  const [pwValue, setPwValue] = useState('');

  // 频道管理：新建/编辑表单、删除确认、行内「更多」菜单。
  const [chanDialog, setChanDialog] = useState<{ mode: 'create' | 'edit'; target: ChannelNode | null } | null>(null);

  const [chanIconBusy, setChanIconBusy] = useState(false);

  const chanIconInput = useRef<HTMLInputElement | null>(null);

  const [chanForm, setChanForm] = useState<ChanForm>(() => defaultChanForm());

  const [deleteTarget, setDeleteTarget] = useState<ChannelNode | null>(null);

  const [chanMenuId, setChanMenuId] = useState<number | null>(null);

  const [memMenuId, setMemMenuId] = useState<number | null>(null);

  // 成员管理：踢出频道 / 踢出服务器 / 封禁（弹窗里填原因、选封禁时长）。
  const [modTarget, setModTarget] = useState<{ member: Member; kind: 'channel' | 'server' | 'ban' } | null>(null);

  const [modReason, setModReason] = useState('');

  const [banSeconds, setBanSeconds] = useState(600);

  const transferSignal = useTransferSignal(fileToken, state.ownChannel);


  // 一次性摊平整棵树：既保留父→子顺序，又方便过滤。
  const flat = useMemo(() => flatten(state.tree), [state.tree]);


  // 同一父频道下的频道（按显示顺序）；频道排序的上移/下移据此判断相邻项。
  const siblingChannels = useMemo(() => {
    const m = new Map<number, ChannelNode[]>();
    for (const { channel } of flat) {
      const arr = m.get(channel.parent);
      if (arr) arr.push(channel);
      else m.set(channel.parent, [channel]);
    }
    return m;
  }, [flat]);


  const q = query.trim().toLowerCase();

  const visible = useMemo(() => {
    if (!q) return flat;
    return flat.filter(
      (row) =>
        (row.channel.display || row.channel.name).toLowerCase().includes(q) ||
        row.channel.clients.some((m) => m.nickname.toLowerCase().includes(q)),
    );
  }, [flat, q]);


  const toggleCollapse = (id: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });


  const tryJoin = (ch: ChannelNode) => {
    if (ch.spacer) return;
    if (ch.id === state.ownChannel) {
      setMobilePane('chat');
      return;
    }
    if (ch.password) {
      setPwValue('');
      setPwChannel(ch);
      return;
    }
    onJoinChannel(ch.id);
    setMobilePane('chat');
  };


  const submitPassword = () => {
    if (!pwChannel) return;
    onJoinChannel(pwChannel.id, pwValue);
    setPwChannel(null);
    setPwValue('');
    setMobilePane('chat');
  };


  // —— 频道管理：新建 / 编辑 / 删除 ——
  const openCreateChannel = (parent = 0) => {
    setChanForm({ ...defaultChanForm(), parent });
    setChanDialog({ mode: 'create', target: null });
  };


  const openEditChannel = (ch: ChannelNode) => {
    setChanForm({
      name: ch.display || ch.name,
      description: ch.description ?? '',
      parent: ch.parent,
      kind: ch.kind ?? 'permanent',
      password: ch.password,
      newPassword: '',
      codec: ch.codec ?? 4,
      quality: ch.quality ?? 6,
      maxClients: ch.maxClients ?? -1,
      iconId: ch.iconId ?? 0,
    });
    setChanDialog({ mode: 'edit', target: ch });
  };


  const pickChanIcon = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      Toast.warning('请选择图片文件');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      Toast.warning('图片太大，请选 20 MB 以内的图片');
      return;
    }
    if (!fileToken) {
      showError('文件传输还没准备好，请稍后再试');
      return;
    }
    setChanIconBusy(true);
    try {
      const blob = await makeChannelIconPng(file);
      // 图标 id 由客户端给出，取 1000 以上的随机值，指向服务器文件 /icon_<id>。
      // 控制在 2^31 以内，避免超出 TS 的 int 范围导致权限值/图标 id 出错。
      const id = 1000 + Math.floor(Math.random() * 2_000_000_000);
      const path = `/icon_${id}`;
      const named = new File([blob], `icon_${id}.png`, { type: 'image/png' });
      await uploadFile({ signal: transferSignal.current, token: fileToken, cid: 0, path, file: named, overwrite: true });
      setChanForm((f) => ({ ...f, iconId: id }));
      Toast.success('频道头像已上传，保存后生效');
    } catch (e) {
      showError(e instanceof Error ? e.message : '频道头像上传失败');
    } finally {
      setChanIconBusy(false);
    }
  };


  const submitChannel = () => {
    const name = chanForm.name.trim();
    if (!name) {
      Toast.warning('请填写频道名称');
      return;
    }
    const target = chanDialog?.target ?? null;
    // 已经设了密码的频道，编辑时留空表示不改，不算错；新建或由无到有必须给密码。
    if (chanForm.password && !target?.password && !chanForm.newPassword.trim()) {
      Toast.warning('请填写频道密码，或取消勾选「有密码」');
      return;
    }
    if (chanDialog?.mode === 'create') {
      onCreateChannel?.({
        name,
        description: chanForm.description.trim() || undefined,
        kind: chanForm.kind,
        password: chanForm.password,
        newPassword: chanForm.password ? chanForm.newPassword : '',
        codec: chanForm.codec,
        quality: chanForm.quality,
        maxClients: chanForm.maxClients,
        parent: chanForm.parent,
        after: 0,
        iconId: chanForm.iconId > 0 ? chanForm.iconId : undefined,
      });
      setChanDialog(null);
      return;
    }
    if (!target) return;
    const patch: ChannelPatch = {};
    if (name !== (target.display || target.name)) patch.name = name;
    if (chanForm.description !== (target.description ?? '')) patch.description = chanForm.description.trim();
    if (chanForm.kind !== (target.kind ?? 'permanent')) patch.kind = chanForm.kind;
    if (chanForm.password !== target.password) patch.password = chanForm.password;
    if (chanForm.password && chanForm.newPassword.trim()) patch.newPassword = chanForm.newPassword;
    if (chanForm.codec !== target.codec) patch.codec = chanForm.codec;
    if (chanForm.quality !== (target.quality ?? 6)) patch.quality = chanForm.quality;
    if (chanForm.maxClients !== target.maxClients) patch.maxClients = chanForm.maxClients;
    if (chanForm.iconId !== (target.iconId ?? 0)) patch.iconId = chanForm.iconId;
    if (Object.keys(patch).length === 0) {
      Toast.info('频道没有改动');
      setChanDialog(null);
      return;
    }
    onEditChannel?.(target.id, patch);
    setChanDialog(null);
  };


  const confirmDeleteChannel = () => {
    if (!deleteTarget) return;
    onDeleteChannel?.(deleteTarget.id);
    setDeleteTarget(null);
  };


  // 频道排序：与相邻的同级频道交换 channel_order（服务器按 order 升序排列）。
  const moveChannel = (channel: ChannelNode, dir: -1 | 1) => {
    const sibs = siblingChannels.get(channel.parent) ?? [];
    const i = sibs.findIndex((c) => c.id === channel.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= sibs.length) return;
    const other = sibs[j];
    onEditChannel?.(channel.id, { after: other.order ?? j });
    onEditChannel?.(other.id, { after: channel.order ?? i });
  };


  // 成员管理：打开弹窗（踢出频道 / 踢出服务器 / 封禁），提交时带上原因与时长。
  const openMod = (member: Member, kind: 'channel' | 'server' | 'ban') => {
    setModReason('');
    setBanSeconds(600);
    setModTarget({ member, kind });
  };

  const submitMod = () => {
    if (!modTarget) return;
    const reason = modReason.trim();
    if (modTarget.kind === 'channel') onKickFromChannel?.(modTarget.member, reason);
    else if (modTarget.kind === 'server') onKickMember?.(modTarget.member, reason);
    else onBanMember?.(modTarget.member, banSeconds, reason);
    setModTarget(null);
  };
  return {
    searchOpen,
    query,
    setQuery,
    setSearchOpen,
    openCreateChannel,
    visible,
    collapsed,
    q,
    siblingChannels,
    tryJoin,
    toggleCollapse,
    chanMenuId,
    setChanMenuId,
    openEditChannel,
    moveChannel,
    setDeleteTarget,
    stickySpeakingIds,
    memMenuId,
    setMemMenuId,
    openMod,
    chanDialog,
    setChanDialog,
    chanForm,
    setChanForm,
    chanIconBusy,
    chanIconInput,
    pickChanIcon,
    flat,
    submitChannel,
    deleteTarget,
    confirmDeleteChannel,
    pwChannel,
    setPwChannel,
    pwValue,
    setPwValue,
    submitPassword,
    modTarget,
    setModTarget,
    modReason,
    setModReason,
    banSeconds,
    setBanSeconds,
    submitMod,
  };
}
