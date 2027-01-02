import { useMemo } from "react";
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
  const gatewayState = useGatewayState();
  const recoveryState = useRecoveryState();
  const accountState = useAccountState();
  const chatHistory = useChatHistory({ ...gatewayState, ...recoveryState });
  const voice = useVoice({ ...gatewayState, ...recoveryState });
  const stream = useStream({ ...gatewayState, ...recoveryState });
  const gateway = useGateway({ ...gatewayState, ...recoveryState, ...stream, ...voice, ...chatHistory, ...accountState });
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

  const connected = !recoveryView && state?.phase === 'connected';

  const content = useMemo(() => {
    if (!state) {
      return (
        <ConnectPage
          tokenNeeded={tokenNeeded}
          token={token}
          onTokenChange={setToken}
          connecting={connecting}
          error={error}
          account={account}
          bookmarks={bookmarks}
          onConnect={connect}
          onDismissError={() => setError(null)}
          onAccountLogin={accountLogin}
          onAccountLogout={accountLogout}
          onAccountRefresh={accountRefresh}
          gatewayWakeAttempt={gatewayWakeAttempt}
        />
      );
    }
    return (
      <ServerHome
        key={sessionKey}
        recovering={!!recoveryView}
        state={state}
        chat={visibleChat}
        allChat={chat}
        chatMore={historyMore}
        chatBusy={historyBusy}
        onLoadMoreChat={loadMoreHistory}
        files={files}
        fileToken={state.fileToken ?? ''}
        avatarToken={state.avatarToken ?? ''}
        account={account}
        friends={friends}
        cloud={cloud}
        cloudChat={cloudChat}
        cloudNotice={cloudNotice}
        onCloudConnect={cloudConnect}
        onCloudDisconnect={cloudDisconnect}
        onCloudOpen={cloudOpen}
        onCloudSend={cloudSendTo}
        onCloudHistory={cloudLoadHistory}
        onDismissCloudNotice={() => setCloudNotice(null)}
        onAccountLogout={accountLogout}
        onAccountRefresh={accountRefresh}
        onAvatarChange={changeAccountAvatar}
        onAvatarRemove={removeAccountAvatarNow}
        pingTotal={pingTotal}
        pingHistory={pingHistory}
        micOn={micOn}
        micLevel={micLevel}
        micGain={micGain}
        outputGain={outputGain}
        micDeviceId={micDeviceId}
        outputDeviceId={outputDeviceId}
        outputDeviceSupported={outputDeviceSupported}
        volumes={volumes}
        talkingIds={voiceTalking}
        ownTalking={ownTalking}
        micMode={micMode}
        micProcessing={micProcessing}
        micStatus={micStatus}
        rnnoiseEnabled={RNNOISE_ENABLED}
        onMicRetry={retryMic}
        autoMicEnabled={autoMicEnabled}
        restoreMicState={restoreMicState}
        onAutoMicEnabledChange={setAutoMicEnabled}
        onRestoreMicStateChange={setRestoreMicState}
        pttHeld={pttHeld}
        audioReady={audioReady}
        stream={streamState}
        webLive={webLive}
        notifyOn={notifyOn}
        notifySupported={notifySupported()}
        notifyPermissionState={notifyPermissionState}
        onToggleNotify={toggleNotify}
        liveNotifyOn={liveNotifyOn}
        onToggleLiveNotify={toggleLiveNotify}
        away={state.away}
        awayMessage={state.awayMessage}
        onToggleAway={toggleAway}
        onSetAwayMessage={setAwayMessage}
        onMicMode={setMicMode}
        onMicProcessingChange={changeMicProcessing}
        onPttHold={holdPtt}
        onJoinChannel={joinChannel}
        onSay={say}
        onRename={rename}
        onPrivately={sayTo}
        onListFiles={listFiles}
        onMicGain={changeMicGain}
        onOutputGain={changeOutputGain}
        onMicDeviceChange={changeMicDevice}
        onOutputDeviceChange={changeOutputDevice}
        onMemberVolume={changeMemberVolume}
        onToggleInput={toggleInput}
        onToggleOutput={toggleOutput}
        onDisconnect={disconnect}
        onShareLink={makeShareLink}
        onReconnect={reconnectSame}
        onShareScreen={shareScreen}
        onShareLive={shareLive}
        onStopShare={stopShare}
        onVolcMount={mountVolc}
        onWatch={watchStream}
        onStopWatch={stopWatch}
        onCreateChannel={createChannel}
        onEditChannel={editChannel}
        onDeleteChannel={deleteChannel}
        onKickMember={kickMember}
        onKickFromChannel={kickFromChannel}
        onBanMember={banMember}
        personDetails={personDetails}
        onPerson={requestPerson}
        serverEvents={serverEvents}
        onRequestEvents={requestServerEvents}
        onPoke={poke}
        pokeText={pokeText}
        onPokeText={setPokeText}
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
