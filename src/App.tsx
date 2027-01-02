import { useLayoutEffect, useMemo, useRef } from "react";
import type { AppHandlers } from "./hooks/contracts";
import "./recovery.css";
import { notifySupported } from "./notify";
import ConnectPage from "./components/ConnectPage";
import ServerHome from "./components/ServerHome";
import PresenceToasts from "./components/channel/PresenceToasts";
import { useGatewayState, useGateway } from "./hooks/useGateway";
import { useRecoveryState, useRecovery } from "./hooks/useRecovery";
import { useAccountState, useAccount } from "./hooks/useAccount";
import { useChatHistory } from "./hooks/useChatHistory";
import { useVoice, RNNOISE_ENABLED } from "./hooks/useVoice";
import { useStream } from "./hooks/useStream";

export default function App() {
  const handlers = useRef<AppHandlers | null>(null);
  const gatewayState = useGatewayState();
  const recoveryState = useRecoveryState();
  const accountState = useAccountState();
  const chatHistory = useChatHistory({ ...gatewayState, ...recoveryState });
  const voice = useVoice({ ...gatewayState, ...recoveryState });
  const stream = useStream({ ...gatewayState, ...recoveryState });
  const gateway = useGateway({ ...gatewayState, ...recoveryState, ...stream, ...voice, ...chatHistory, ...accountState }, handlers);
  const accountActions = useAccount({ ...gatewayState, ...accountState, ...gateway, ...recoveryState });
  const recoveryActions = useRecovery({ ...recoveryState, ...gateway, ...gatewayState, ...accountState, ...voice, ...stream });
  const { recoveryView, recovery } = recoveryState;
  const { state, tokenNeeded, token, setToken, connecting, error, setError, gatewayWakeAttempt, sessionKey, files, pingTotal, pingHistory, personDetails, serverEvents, presenceNotices } = gatewayState;
  const { account, bookmarks, friends, cloud, cloudChat, cloudNotice, setCloudNotice } = accountState;
  const { connect, toggleAway, setAwayMessage, rename, listFiles, disconnect, makeShareLink, createChannel, editChannel, deleteChannel, kickMember, kickFromChannel, banMember, requestPerson, requestServerEvents } = gateway;
  const { accountLogin, accountLogout, accountRefresh, cloudConnect, cloudDisconnect, cloudOpen, cloudSendTo, cloudLoadHistory, changeAccountAvatar, removeAccountAvatarNow } = accountActions;
  const { visibleChat, chat, historyMore, historyBusy, loadMoreHistory, notifyOn, notifyPermissionState, toggleNotify, say, sayTo, poke, pokeText, setPokeText } = chatHistory;
  const { micOn, micLevel, micGain, outputGain, micDeviceId, outputDeviceId, outputDeviceSupported, volumes, voiceTalking, ownTalking, micMode, micProcessing, micStatus, retryMic, autoMicEnabled, restoreMicState, setAutoMicEnabled, setRestoreMicState, pttHeld, audioReady, setMicMode, changeMicProcessing, holdPtt, changeMicGain, changeOutputGain, changeMicDevice, changeOutputDevice, changeMemberVolume, toggleInput, toggleOutput } = voice;
  const { streamState, webLive, liveNotifyOn, toggleLiveNotify, shareScreen, shareLive, stopShare, mountVolc, watchStream, stopWatch } = stream;
  const { joinChannel, reconnectSame } = recoveryActions;

  useLayoutEffect(() => {
    handlers.current = {
      account: accountState.accountHandlers,
      chat: chatHistory.chatHandlers,
      voice: voice.voiceHandlers,
      stream: stream.streamHandlers,
    };
    return () => { handlers.current = null; };
  });

  const connected = !recoveryView && state?.phase === 'connected';

  const content = useMemo(() => {
    if (!state) {
      return (
        <ConnectPage

        connection={{
          tokenNeeded,
          token,
          onTokenChange: setToken,
          connecting,
          error,
          onConnect: connect,
          onDismissError: () => setError(null),
          gatewayWakeAttempt,
        }}
        account={{
          account,
          bookmarks,
          onAccountLogin: accountLogin,
          onAccountLogout: accountLogout,
          onAccountRefresh: accountRefresh,
        }}
      />
      );
    }
    return (
      <ServerHome
        key={sessionKey}
        state={state}
        recovery={{
          recovering: !!recoveryView,
          onReconnect: reconnectSame,
        }}
        chat={{
          chat: visibleChat,
          allChat: chat,
          chatMore: historyMore,
          chatBusy: historyBusy,
          onLoadMoreChat: loadMoreHistory,
          notifyOn,
          notifySupported: notifySupported(),
          notifyPermissionState,
          onToggleNotify: toggleNotify,
          onSay: say,
          onPrivately: sayTo,
          pokeText,
          onPokeText: setPokeText,
        }}
        files={{
          files,
          fileToken: state.fileToken ?? '',
          onListFiles: listFiles,
        }}
        server={{
          avatarToken: state.avatarToken ?? '',
          pingTotal,
          pingHistory,
          away: state.away,
          awayMessage: state.awayMessage,
          onToggleAway: toggleAway,
          onSetAwayMessage: setAwayMessage,
          onRename: rename,
          onDisconnect: disconnect,
          onShareLink: makeShareLink,
          serverEvents,
          onRequestEvents: requestServerEvents,
        }}
        account={{
          account,
          friends,
          cloud,
          cloudChat,
          cloudNotice,
          onCloudConnect: cloudConnect,
          onCloudDisconnect: cloudDisconnect,
          onCloudOpen: cloudOpen,
          onCloudSend: cloudSendTo,
          onCloudHistory: cloudLoadHistory,
          onDismissCloudNotice: () => setCloudNotice(null),
          onAccountLogout: accountLogout,
          onAccountRefresh: accountRefresh,
          onAvatarChange: changeAccountAvatar,
          onAvatarRemove: removeAccountAvatarNow,
        }}
        voice={{
          micOn,
          micLevel,
          micGain,
          outputGain,
          micDeviceId,
          outputDeviceId,
          outputDeviceSupported,
          volumes,
          talkingIds: voiceTalking,
          ownTalking,
          micMode,
          micProcessing,
          micStatus,
          rnnoiseEnabled: RNNOISE_ENABLED,
          onMicRetry: retryMic,
          autoMicEnabled,
          restoreMicState,
          onAutoMicEnabledChange: setAutoMicEnabled,
          onRestoreMicStateChange: setRestoreMicState,
          pttHeld,
          audioReady,
          onMicMode: setMicMode,
          onMicProcessingChange: changeMicProcessing,
          onPttHold: holdPtt,
          onMicGain: changeMicGain,
          onOutputGain: changeOutputGain,
          onMicDeviceChange: changeMicDevice,
          onOutputDeviceChange: changeOutputDevice,
          onMemberVolume: changeMemberVolume,
          onToggleInput: toggleInput,
          onToggleOutput: toggleOutput,
        }}
        stream={{
          stream: streamState,
          webLive,
          liveNotifyOn,
          onToggleLiveNotify: toggleLiveNotify,
          onShareScreen: shareScreen,
          onShareLive: shareLive,
          onStopShare: stopShare,
          onVolcMount: mountVolc,
          onWatch: watchStream,
          onStopWatch: stopWatch,
        }}
        channel={{
          onJoinChannel: joinChannel,
          onCreateChannel: createChannel,
          onEditChannel: editChannel,
          onDeleteChannel: deleteChannel,
          onKickMember: kickMember,
          onKickFromChannel: kickFromChannel,
          onBanMember: banMember,
          personDetails,
          onPerson: requestPerson,
          onPoke: poke,
        }}
      />
    );
  }, [state, sessionKey, recoveryView, visibleChat, chat, historyMore, historyBusy, loadMoreHistory, files, account, friends, cloud, cloudChat, cloudNotice, cloudConnect, cloudDisconnect, cloudOpen, cloudSendTo, cloudLoadHistory, accountLogout, accountRefresh, changeAccountAvatar, removeAccountAvatarNow, pingTotal, pingHistory, micOn, micLevel, micGain, outputGain, micDeviceId, outputDeviceId, outputDeviceSupported, volumes, voiceTalking, ownTalking, micMode, micProcessing, micStatus, retryMic, autoMicEnabled, restoreMicState, setAutoMicEnabled, setRestoreMicState, pttHeld, audioReady, streamState, webLive, notifyOn, notifyPermissionState, toggleNotify, liveNotifyOn, toggleLiveNotify, toggleAway, setAwayMessage, setMicMode, changeMicProcessing, holdPtt, joinChannel, say, rename, sayTo, listFiles, changeMicGain, changeOutputGain, changeMicDevice, changeOutputDevice, changeMemberVolume, toggleInput, toggleOutput, disconnect, makeShareLink, reconnectSame, shareScreen, shareLive, stopShare, mountVolc, watchStream, stopWatch, createChannel, editChannel, deleteChannel, kickMember, kickFromChannel, banMember, personDetails, requestPerson, serverEvents, requestServerEvents, poke, pokeText, setPokeText, tokenNeeded, token, setToken, connecting, error, bookmarks, connect, accountLogin, gatewayWakeAttempt, setError, setCloudNotice]);

  return (
    <div className={connected ? 'app app-connected' : 'app'}>
      {content}
      {recoveryView && (
        <div className="recovery-notice" role="status">
          <span>{recoveryView.message} · 显示断线前内容</span>
          {recoveryView.mic && <button onClick={() => recovery.mute()}>保持闭麦</button>}
          {(recoveryView.waiting || recoveryView.stopped) &&
            <button onClick={reconnectSame}>{recoveryView.stopped ? '手动重连' : '立即重试'}</button>}
          {!recoveryView.stopped && <button onClick={() => recovery.stop()}>取消</button>}
          <button onClick={disconnect}>离开</button>
        </div>
      )}
      <PresenceToasts items={presenceNotices} />
    </div>
  );
}
