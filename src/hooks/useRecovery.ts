import { useCallback, useEffect, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { Recovery, type RecoveryView } from "../recovery";
import { findChannel, guestAccount } from "../protocol";
import { initialStreamState } from "../stream";
import { diffPresence } from "../presence";
import { idleMicStatus } from "../audio/mic-processing.ts";
import type { UseGatewayResult, UseGatewayStateResult } from "./useGateway";
import type { UseAccountStateResult } from "./useAccount";
import type { UseVoiceResult } from "./useVoice";
import type { UseStreamResult } from "./useStream";

export function useRecoveryState() {

  const [recovery] = useState(() => new Recovery());

  const [recoveryView, setRecoveryView] = useState<RecoveryView | null>(null);
  return {
    recovery,
    recoveryView,
    setRecoveryView,
  };
}

export type UseRecoveryStateResult = ReturnType<typeof useRecoveryState>;

type UseRecoveryDeps =
  Pick<UseRecoveryStateResult, "recovery" | "setRecoveryView"> &
  Pick<UseGatewayResult, "disconnect" | "doConnect" | "openGateway"> &
  Pick<UseGatewayStateResult, "commitState" | "setError" | "lastCreds" | "gatewayRef" | "stateRef" | "presenceBaseline" | "setPresenceNotices" | "setFiles" | "setPersonDetails" | "setPing" | "setPingHistory" | "gwPingWindow" | "srvPingWindow" | "setState"> &
  Pick<UseAccountStateResult, "setAccount"> &
  Pick<UseVoiceResult, "micRef" | "micOp" | "micSequence" | "micWantedRef" | "micSwitchRef" | "pendingGainUnmuteRef" | "micVolumeMutedRef" | "setMicOn" | "setMicLevel" | "setPttHeld" | "setMicStatus" | "micProcessingRef" | "playerRef" | "talking" | "ensurePlayer" | "autoMicEnabledRef" | "restoreMicStateRef" | "startMic"> &
  Pick<UseStreamResult, "pendingLiveRef" | "liveNoticeRef" | "streamRef" | "setStreamState" | "setWebLive" | "bindStream">;

export function useRecovery(deps: UseRecoveryDeps) {
  const {
    commitState,
    recovery,
    setRecoveryView,
    disconnect,
    doConnect,
    openGateway,
    setError,
    lastCreds,
    gatewayRef,
    stateRef,
    presenceBaseline,
    setPresenceNotices,
    setFiles,
    setPersonDetails,
    setPing,
    setPingHistory,
    gwPingWindow,
    srvPingWindow,
    setState,
    setAccount,
    micRef,
    micOp,
    micSequence,
    micWantedRef,
    micSwitchRef,
    pendingGainUnmuteRef,
    micVolumeMutedRef,
    setMicOn,
    setMicLevel,
    setPttHeld,
    setMicStatus,
    micProcessingRef,
    playerRef,
    talking,
    ensurePlayer,
    autoMicEnabledRef,
    restoreMicStateRef,
    startMic,
    pendingLiveRef,
    liveNoticeRef,
    streamRef,
    setStreamState,
    setWebLive,
    bindStream,
  } = deps;

  const reconnectSame = useCallback(() => {
    if (!recovery.active) return;
    if (recovery.options && recovery.legacy) {
      const opts = recovery.options;
      if (!opts.guest) {
        disconnect();
        setError('请登录原账号后手动进服');
        return;
      }
      void doConnect(opts, lastCreds.current.token, true);
      return;
    }
    recovery.retry(true);
  }, [recovery, doConnect, lastCreds, disconnect, setError]);

  useEffect(() => {
    recovery.hooks = {
      enabled: () => import.meta.env.VITE_AUTO_RECONNECT !== 'false' && localStorage.getItem('huixiang.autoReconnect') !== 'off',
      gateway: () => gatewayRef.current,
      open: timeout => openGateway(lastCreds.current.token, timeout),
      drop: () => {
        const g = gatewayRef.current;
        gatewayRef.current = null;
        g?.close();
        setAccount(guestAccount());
      },
      render: setRecoveryView,
      channel: (s, id) => findChannel(s.tree, id),
      pause: () => {
        const s = stateRef.current!;
        const resume = !!micRef.current && !s.inputMuted;
        micOp.current++;
        micSequence.current++;
        micWantedRef.current = false;
        micSwitchRef.current = null;
        pendingGainUnmuteRef.current = null;
        micVolumeMutedRef.current = false;
        micRef.current?.stop();
        micRef.current = null;
        setMicOn(false);
        setMicLevel(0);
        setPttHeld(false);
        setMicStatus(idleMicStatus(micProcessingRef.current.noiseMode));
        playerRef.current?.close();
        playerRef.current = null;
        talking.reset();
        presenceBaseline.current = null;
        setPresenceNotices([]);
        pendingLiveRef.current = null;
        liveNoticeRef.current = null;
        streamRef.current?.reset();
        streamRef.current = null;
        setStreamState(initialStreamState);
        setWebLive([]);
        setFiles(null);
        setPersonDetails({});
        setPing({ gateway: null, server: null });
        setPingHistory([]);
        gwPingWindow.current.reset();
        srvPingWindow.current.reset();
        const frozen = { ...s, inputMuted: true, fileToken: '', avatarToken: '' };
        commitState(frozen);
        return resume;
      },
      resume: (s, since, notice) => {
        const g = gatewayRef.current!;
        const outputMuted = stateRef.current?.outputMuted ?? true;
        const next = { ...s, inputMuted: true, outputMuted };
        stateRef.current = next;
        presenceBaseline.current = diffPresence(null, s.tree, s.ownChannel, s.ownId).baseline;
        setState(next);
        setWebLive(s.webLive ?? []);
        setError(null);
        ensurePlayer().setMuted(outputMuted);
        bindStream(g);
        g.setMuted(true, outputMuted);
        if (notice) Toast.info(notice);
        if (since !== null && autoMicEnabledRef.current && restoreMicStateRef.current) {
          void startMic(true, undefined, undefined, since).then(ok => {
            if (!ok && gatewayRef.current === g && !recovery.active && !micRef.current)
              Toast.info('已重新连接，麦克风已关闭');
          });
        }
      },
    };
  }, [recovery, bindStream, openGateway, ensurePlayer, talking, startMic, setMicStatus, setRecoveryView, gatewayRef, lastCreds, setAccount, stateRef, micRef, micOp, micSequence, micWantedRef, micSwitchRef, pendingGainUnmuteRef, micVolumeMutedRef, setMicOn, setMicLevel, setPttHeld, micProcessingRef, playerRef, presenceBaseline, setPresenceNotices, pendingLiveRef, liveNoticeRef, streamRef, setStreamState, setWebLive, setFiles, setPersonDetails, setPing, setPingHistory, gwPingWindow, srvPingWindow, setState, setError, autoMicEnabledRef, restoreMicStateRef, commitState]);

  useEffect(() => {
    const wake = () => {
      gatewayRef.current?.checkHealth();
      recovery.tick();
    };
    const online = () => {
      gatewayRef.current?.checkHealth();
      recovery.retry();
    };
    const hide = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const g = gatewayRef.current;
      gatewayRef.current = null;
      g?.close();
      recovery.lost(g?.lastReply ?? Date.now());
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', online);
    window.addEventListener('storage', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', online);
      window.removeEventListener('storage', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [gatewayRef, recovery]);

  const joinChannel = useCallback((cid: number, password = '') => {
    recovery.join(cid, password);
  }, [recovery]);
  return {
    reconnectSame,
    joinChannel,
  };
}

export type UseRecoveryResult = ReturnType<typeof useRecovery>;
