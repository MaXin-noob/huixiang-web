import { useMemo, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../feedback";
import { initialStreamState, type LiveClarity } from "../stream";
import { eachMember, emptyCloud, emptyContacts, type Member } from "../protocol";
import { resolveChatLines } from "../ui";
import FilesPanel from "./files/FilesPanel";
import FriendsPanel from "./chat/FriendsPanel";
import SettingsPage from "./settings/SettingsPage";
import "./server-home.css";
import { Avatar } from "./MemberAvatar";
import { cleanChannelDescription } from "./serverHomeFormat";
import { findChannelSafe } from "./channel/channelForm";
import ServerEvents from "./channel/ServerEvents";
import ChannelDialog from "./channel/ChannelDialog";
import ChannelDeleteDialog from "./channel/ChannelDeleteDialog";
import ChannelPasswordDialog from "./channel/ChannelPasswordDialog";
import MemberModerationDialog from "./channel/MemberModerationDialog";
import { useChannelRail } from "./channel/useChannelRail";
import { useServerInfo } from "./channel/useServerInfo";
import { useServerSettings } from "./settings/useServerSettings";
import { useProfileSettings } from "./settings/useProfileSettings";
import { useShareDialog } from "./channel/useShareDialog";
import type { ServerHomeProps } from "./serverHomeProps";
import ChannelRail from "./channel/ChannelRail";
import ChatPanel from "./chat/ChatPanel";



export default function ServerHome(props: ServerHomeProps) {
  const {
    state,
    chat: chatProp,
    chatMore,
    chatBusy,
    onLoadMoreChat,
    avatarToken,
    account,
    onAvatarChange,
    onAvatarRemove,
    pingTotal,
    pingHistory,
    micOn,
    micLevel,
    ownTalking,
    talkingIds,
    onJoinChannel,
    onSay,
    recovering,
    onRename,
    onToggleInput,
    onToggleOutput,
    onDisconnect,
    onShareLink,
    serverEvents = [],
    onRequestEvents,
    micMode = 'auto',
    onMicMode,
    micProcessing,
    onMicProcessingChange,
    micStatus,
    rnnoiseEnabled,
    onMicRetry,
    autoMicEnabled = true,
    onAutoMicEnabledChange,
    restoreMicState = true,
    onRestoreMicStateChange,
    pttHeld = false,
    onPttHold,
    audioReady = false,
    micGain = 1,
    onMicGain,
    outputGain = 1,
    onOutputGain,
    micDeviceId = '',
    onMicDeviceChange,
    outputDeviceId = '',
    outputDeviceSupported = false,
    onOutputDeviceChange,
    away = false,
    awayMessage = '',
    onToggleAway,
    onSetAwayMessage,
    personDetails,
    onPerson,
    onPoke,
    pokeText = '',
    onPokeText,
    volumes,
    onMemberVolume,
    fileToken = '',
    files = null,
    onListFiles,
    friends = emptyContacts(),
    cloud = emptyCloud(),
    cloudChat = null,
    cloudNotice = null,
    onCloudConnect,
    onCloudDisconnect,
    onCloudOpen,
    onCloudSend,
    onCloudHistory,
    onDismissCloudNotice,
    allChat = [],
    onPrivately,
    notifyOn = false,
    notifySupported = false,
    notifyPermissionState = 'default',
    onToggleNotify,
    liveNotifyOn = true,
    onToggleLiveNotify,
    stream = initialStreamState,
    webLive = [],
    onShareScreen,
    onShareLive,
    onStopShare,
    onVolcMount,
    onWatch,
    onStopWatch,
    onCreateChannel,
    onEditChannel,
    onDeleteChannel,
    onKickMember,
    onKickFromChannel,
    onBanMember,
  } = { state: props.state, ...props.server, ...props.channel, ...props.voice, ...props.chat, ...props.files, ...props.account, ...props.stream, ...props.recovery };

  const connected = !recovering && state.phase === 'connected';
  const ownChannelNode = useMemo(() => findChannelSafe(state.tree, state.ownChannel), [state.tree, state.ownChannel]);
  // 历史记录存的是旧 clientId；重连后按稳定 UID 对齐当前成员，补全头像字段后再渲染。
  const chat = useMemo(
    () => resolveChatLines(chatProp, state.tree, state.ownId),
    [chatProp, state.tree, state.ownId],
  );
  const channelName = ownChannelNode ? ownChannelNode.display || ownChannelNode.name : '频道';
  const channelDesc = ownChannelNode ? cleanChannelDescription(ownChannelNode.description ?? '') : '';
  // 当前频道里正在直播的人（原生 P2P 或网页直播），用于频道头显示多人同时直播
  const liveInChannel = (ownChannelNode?.clients ?? []).filter(
    (m) => m.streaming || webLive.some((p) => p.from === m.id),
  );
  const [moreOpen, setMoreOpen] = useState(false);
  // 网页直播开播前的清晰度选择弹窗
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);
  const [liveClarity, setLiveClarity] = useState<LiveClarity>('1080p');
  const [filesOpen, setFilesOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  /** 移动端：频道页 / 聊天页。桌面端由 CSS 忽略，不影响双栏布局。 */
  const [mobilePane, setMobilePane] = useState<'channels' | 'chat'>('channels');

  // 好友是否正连在这台服务器上：uid → clientId；昵称兜底（好友的 identifier 就是 TS 身份 UID）
  const onlineUids = useMemo(() => {
    const m = new Map<string, number>();
    eachMember(state.tree, (c) => {
      if (c.uid) m.set(c.uid, c.id);
    });
    return m;
  }, [state.tree]);
  const onlineByName = useMemo(() => {
    const m = new Map<string, number>();
    eachMember(state.tree, (c) => {
      if (c.nickname) m.set(c.nickname, c.id);
    });
    return m;
  }, [state.tree]);
  const memberById = useMemo(() => {
    const m = new Map<number, Member>();
    eachMember(state.tree, (c) => m.set(c.id, c));
    return m;
  }, [state.tree]);

  /** 好友/云聊天入口：按钮一直显示；访客点击提示需登录 myTeamSpeak 账号。 */
  const openFriends = () => {
    if (account.phase !== 'signedIn') {
      Toast.info('请使用 TeamSpeak 账号登录后使用');
      return;
    }
    setFriendsOpen((v) => !v);
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(state.address);
      Toast.success('地址已复制');
    } catch {
      showError('复制失败');
    }
  };
  const { searchOpen, query, setQuery, setSearchOpen, openCreateChannel, visible, collapsed, q, siblingChannels, tryJoin, toggleCollapse, chanMenuId, setChanMenuId, openEditChannel, moveChannel, setDeleteTarget, stickySpeakingIds, memMenuId, setMemMenuId, openMod, chanDialog, setChanDialog, chanForm, setChanForm, chanIconBusy, chanIconInput, pickChanIcon, flat, submitChannel, deleteTarget, confirmDeleteChannel, pwChannel, setPwChannel, pwValue, setPwValue, submitPassword, modTarget, setModTarget, modReason, setModReason, banSeconds, setBanSeconds, submitMod } = useChannelRail({ state, connected, talkingIds, ownTalking, fileToken, setMobilePane, onJoinChannel, onCreateChannel, onEditChannel, onDeleteChannel, onKickFromChannel, onKickMember, onBanMember });
  const { banner, info, ownMember, online, maxClients, toneTag, pingTone, toneText, fmtPing, latency, uptimeSec, createdAt } = useServerInfo({ state, pingTotal });
  const { serverSettingsOpen, closeServerSettings, bannerBusy, serverPasswordBusy, bannerPreview, bannerFileRef, onServerBannerFile, pickServerBanner, bannerFile, saveServerBanner, passwordStatus, serverPasswordDraft, setServerPasswordDraft, applyServerPassword, clearServerPassword, openServerSettings } = useServerSettings({ banner, info, setMoreOpen, fileToken });
  const { settingsOpen, avatarFileRef, avatarBusy, nicknameDraft, setNicknameDraft, saveNickname, awayMsgDraft, setAwayMsgDraft, saveAwayMessage, onAvatarFile, pickAvatar, confirmRemoveAvatar, setSettingsOpen, openSettings } = useProfileSettings({ ownMember, state, awayMessage, onRename, onSetAwayMessage, onAvatarChange, onAvatarRemove });
  const { openShare, shareOpen, setShareOpen, copyShare, shareUrl } = useShareDialog({ onShareLink });


  return (
    <div className="sh-shell" data-mobile-pane={mobilePane}>
      {/* ================= 左栏 ================= */}
      <ChannelRail
        state={state}
        setMoreOpen={setMoreOpen}
        online={online}
        maxClients={maxClients}
        account={account}
        avatarToken={avatarToken}
        ownMember={ownMember}
        stream={stream}
        moreOpen={moreOpen}
        info={info}
        uptimeSec={uptimeSec}
        createdAt={createdAt}
        copyAddress={copyAddress}
        openServerSettings={openServerSettings}
        onDisconnect={onDisconnect}
        serverInfoProps={{
          state: state,
          openShare: openShare,
          setMoreOpen: setMoreOpen,
          searchOpen: searchOpen,
          query: query,
          setQuery: setQuery,
          setSearchOpen: setSearchOpen,
          recovering: recovering,
          online: online,
          maxClients: maxClients,
          toneTag: toneTag,
          pingTone: pingTone,
          pingTotal: pingTotal,
          toneText: toneText,
          fmtPing: fmtPing,
          pingHistory: pingHistory,
          latency: latency,
          banner: banner
        }}
        channelTreeProps={{
          openCreateChannel: openCreateChannel,
          visible: visible,
          state: state,
          collapsed: collapsed,
          q: q,
          siblingChannels: siblingChannels,
          webLive: webLive,
          tryJoin: tryJoin,
          toggleCollapse: toggleCollapse,
          chanMenuId: chanMenuId,
          setChanMenuId: setChanMenuId,
          openEditChannel: openEditChannel,
          moveChannel: moveChannel,
          setDeleteTarget: setDeleteTarget,
          connected: connected,
          talkingIds: talkingIds,
          ownTalking: ownTalking,
          stickySpeakingIds: stickySpeakingIds,
          account: account,
          avatarToken: avatarToken,
          personDetails: personDetails,
          volumes: volumes,
          onMemberVolume: onMemberVolume,
          onPoke: onPoke,
          onPerson: onPerson,
          onWatch: onWatch,
          memMenuId: memMenuId,
          setMemMenuId: setMemMenuId,
          openMod: openMod
        }}
        voiceControlsProps={{
          state: state,
          ownMember: ownMember,
          avatarToken: avatarToken,
          account: account,
          stream: stream,
          recovering: recovering,
          micOn: micOn,
          micGain: micGain,
          micMode: micMode,
          pttHeld: pttHeld,
          onPttHold: onPttHold,
          onMicGain: onMicGain,
          onToggleInput: onToggleInput,
          outputGain: outputGain,
          onOutputGain: onOutputGain,
          onToggleOutput: onToggleOutput,
          away: away,
          onToggleAway: onToggleAway,
          settingsOpen: settingsOpen,
          serverSettingsOpen: serverSettingsOpen
        }}
        shareDialogProps={{
          shareOpen: shareOpen,
          setShareOpen: setShareOpen,
          copyShare: copyShare,
          shareUrl: shareUrl
        }}
        serverSettingsDialogProps={{
          serverSettingsOpen: serverSettingsOpen,
          closeServerSettings: closeServerSettings,
          bannerBusy: bannerBusy,
          serverPasswordBusy: serverPasswordBusy,
          bannerPreview: bannerPreview,
          bannerFileRef: bannerFileRef,
          onServerBannerFile: onServerBannerFile,
          pickServerBanner: pickServerBanner,
          bannerFile: bannerFile,
          saveServerBanner: saveServerBanner,
          passwordStatus: passwordStatus,
          serverPasswordDraft: serverPasswordDraft,
          setServerPasswordDraft: setServerPasswordDraft,
          applyServerPassword: applyServerPassword,
          clearServerPassword: clearServerPassword
        }}
      />

      <ServerEvents
          eventsOpen={eventsOpen}
          setEventsOpen={setEventsOpen}
          serverEvents={serverEvents}
        />

      {settingsOpen && (
        <SettingsPage
          account={account}
          state={state}
          ownMemberName={ownMember?.nickname ?? state.nickname ?? ''}
          avatar={
            <Avatar
              id={state.ownId}
              name={ownMember?.nickname || state.nickname || account.username || '我'}
              ownId={state.ownId}
              avatarToken={avatarToken}
              accountAvatar={account.avatarUrl}
              size={64}
            />
          }
          avatarFileRef={avatarFileRef}
          avatarBusy={avatarBusy}
          nicknameDraft={nicknameDraft}
          onNicknameDraftChange={setNicknameDraft}
          onSaveNickname={saveNickname}
          awayMsgDraft={awayMsgDraft}
          awayMessage={awayMessage}
          onAwayMsgDraftChange={setAwayMsgDraft}
          onSaveAwayMessage={saveAwayMessage}
          onAvatarFile={onAvatarFile}
          onPickAvatar={pickAvatar}
          onRemoveAvatar={confirmRemoveAvatar}
          notifyOn={notifyOn}
          notifySupported={notifySupported}
          notifyPermissionState={notifyPermissionState}
          onToggleNotify={onToggleNotify}
          liveNotifyOn={liveNotifyOn}
          onToggleLiveNotify={onToggleLiveNotify}
          pokeText={pokeText}
          onPokeText={onPokeText}
          micMode={micMode}
          micOn={micOn}
          micLevel={micLevel}
          micProcessing={micProcessing}
          onMicProcessingChange={onMicProcessingChange}
          micStatus={micStatus}
          rnnoiseEnabled={rnnoiseEnabled}
          onMicRetry={onMicRetry}
          autoMicEnabled={autoMicEnabled}
          onAutoMicEnabledChange={onAutoMicEnabledChange}
          restoreMicState={restoreMicState}
          onRestoreMicStateChange={onRestoreMicStateChange}
          micGain={micGain}
          audioReady={audioReady}
          onMicMode={onMicMode}
          micDeviceId={micDeviceId}
          onMicDeviceChange={onMicDeviceChange}
          outputDeviceId={outputDeviceId}
          outputDeviceSupported={outputDeviceSupported}
          onOutputDeviceChange={onOutputDeviceChange}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* ================= 右栏 ================= */}
      <ChatPanel
        stream={stream}
        onStopShare={onStopShare}
        state={state}
        onStopWatch={onStopWatch}
        onVolcMount={onVolcMount}
        chatHeaderProps={{
          setMobilePane: setMobilePane,
          channelName: channelName,
          ownChannelNode: ownChannelNode,
          liveInChannel: liveInChannel,
          channelDesc: channelDesc,
          onShareScreen: onShareScreen,
          setLiveConfirmOpen: setLiveConfirmOpen,
          stream: stream,
          onStopShare: onStopShare,
          setFilesOpen: setFilesOpen,
          account: account,
          friendsOpen: friendsOpen,
          openFriends: openFriends,
          eventsOpen: eventsOpen,
          onRequestEvents: onRequestEvents,
          setEventsOpen: setEventsOpen,
          settingsOpen: settingsOpen,
          setSettingsOpen: setSettingsOpen,
          openSettings: openSettings
        }}
        liveConfirmDialogProps={{
          liveConfirmOpen: liveConfirmOpen,
          setLiveConfirmOpen: setLiveConfirmOpen,
          liveClarity: liveClarity,
          onShareLive: onShareLive,
          setLiveClarity: setLiveClarity
        }}
        messageListProps={{
          chatBusy: chatBusy,
          chat: chat,
          state: state,
          avatarToken: avatarToken,
          account: account,
          webLive: webLive,
          fileToken: fileToken,
          chatMore: chatMore,
          onLoadMoreChat: onLoadMoreChat
        }}
        chatComposerProps={{
          connected: connected,
          channelName: channelName,
          recovering: recovering,
          state: state,
          onSay: onSay,
          fileToken: fileToken
        }}
      />

      {chanDialog && (
        <ChannelDialog
          setChanDialog={setChanDialog}
          chanDialog={chanDialog}
          chanForm={chanForm}
          setChanForm={setChanForm}
          state={state}
          chanIconBusy={chanIconBusy}
          chanIconInput={chanIconInput}
          pickChanIcon={pickChanIcon}
          flat={flat}
          submitChannel={submitChannel}
        />
      )}

      {deleteTarget && (
        <ChannelDeleteDialog
          setDeleteTarget={setDeleteTarget}
          deleteTarget={deleteTarget}
          confirmDeleteChannel={confirmDeleteChannel}
        />
      )}

      {pwChannel && (
        <ChannelPasswordDialog
          setPwChannel={setPwChannel}
          pwChannel={pwChannel}
          pwValue={pwValue}
          setPwValue={setPwValue}
          submitPassword={submitPassword}
        />
      )}

      {modTarget && (
        <MemberModerationDialog
          setModTarget={setModTarget}
          modTarget={modTarget}
          modReason={modReason}
          setModReason={setModReason}
          banSeconds={banSeconds}
          setBanSeconds={setBanSeconds}
          submitMod={submitMod}
        />
      )}

      {/* 频道文件区：右侧抽屉，复用旧 FilesPanel，浏览/上传/下载/改名/删除/建目录 */}
      <FilesPanel
        open={filesOpen}
        cid={state.ownChannel}
        channelName={channelName}
        token={fileToken}
        listing={files}
        onList={onListFiles ?? (() => {})}
        onClose={() => setFilesOpen(false)}
      />

      {/* 好友与云聊天：右侧抽屉，复用旧 FriendsPanel；在线好友走服务器私聊，离线走 Matrix 云聊天 */}
      <FriendsPanel
        connected={connected}
        open={friendsOpen}
        onClose={() => setFriendsOpen(false)}
        friends={friends}
        account={account}
        cloud={cloud}
        chat={cloudChat}
        notice={cloudNotice}
        onlineUids={onlineUids}
        onlineByName={onlineByName}
        memberById={memberById}
        avatarToken={avatarToken}
        accountAvatar={account.avatarUrl}
        serverLines={allChat}
        ownId={state.ownId}
        onSendServer={(clientId, text) => onPrivately?.(clientId, text)}
        onConnect={onCloudConnect ?? (() => {})}
        onDisconnect={onCloudDisconnect ?? (() => {})}
        onOpenFriend={(friend) => onCloudOpen?.(friend)}
        onSend={(roomId, text) => onCloudSend?.(roomId, text)}
        onHistory={(roomId) => onCloudHistory?.(roomId)}
        onDismissNotice={onDismissCloudNotice ?? (() => {})}
      />

    </div>
  );
}
