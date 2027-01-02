import type { VoiceHandlers } from "./contracts";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../feedback";
import { mayResumeMic } from "../recovery";
import { Gateway } from "../gateway";
import { eachMember, findChannel, memberKey, store, type Member, type MicMode, type MicProcessingOptions } from "../protocol";
import { clampGain, DEFAULT_GAIN } from "../audio/gain";
import { TalkingTracker } from "../talking";
import { CLIENT_COMMAND_EVENT, type ClientCommandDetail } from "../clientSettings";
import { VoicePlayer, webCodecsAvailable } from "../audio/player";
import { MicSender, micCodecAvailable } from "../audio/mic";
import { stopAndShouldFallbackToNative } from "../audio/mic-runtime-fallback.ts";
import { audioOutputSelectionSupported } from "../audio/devices";
import rnnoiseWasmUrl from "../audio/rnnoise/rnnoise.wasm?url";
import { loadRnnoiseModule, rnnoiseAssetSpec } from "../audio/rnnoise/loader.ts";
import { RNNOISE_MANIFEST } from "../audio/rnnoise/manifest.ts";
import { classifyMicError, describeMicErrorCode, errorCodeOf, idleMicStatus, MicError, normalizeMicProcessing, type MicErrorCode, type MicRuntimeStatus, type NoiseMode } from "../audio/mic-processing.ts";
import type { UseGatewayStateResult } from "./useGateway";
import type { UseRecoveryStateResult } from "./useRecovery";

/** 构建期功能开关：只有显式开启的构建才展示 AI 降噪选项；不改变用户已保存的偏好。 */
export const RNNOISE_ENABLED = import.meta.env.VITE_RNNOISE_ENABLED === 'true';

interface StartMicExtra {
  preferredMode?: NoiseMode;
  fallbackReason?: MicErrorCode | null;
  requireNativeConfirmed?: boolean;
  /** 运行中故障回退：已经持有/丢弃了旧实例，不再做“停旧图”。 */
  skipSilentPermission?: boolean;
  /** 降噪重建、重试或运行时回退只换采集链路，不改用户当前输入静音。 */
  preserveInputMute?: boolean;
  /** 换麦整次操作的上下文；普通开麦、降噪重建和运行时回退都不传。 */
  switchContext?: MicSwitchContext;
}

interface MicSwitchContext {
  op: number;
  gateway: Gateway;
  channel: number;
  generation: number;
}

type MicStartResult =
  | { status: 'started'; mic: MicSender }
  | { status: 'failed'; code: MicErrorCode }
  | { status: 'cancelled' };

/** 解码/采集电平超过这条线才算「在说话」，两侧用同一个门槛。 */
const TALK_LEVEL = 0.045;

/**
 * 语音不可用时的提示文案。iOS 上所有浏览器都是 WebKit 内核、换 Chrome/Edge 也没用，
 * 且 Safari 要到 26（iOS 26）才支持 WebCodecs 音频，所以直接说明真实原因和可用做法。
 */
function webCodecsUnsupportedTip(): string {
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    return '这个浏览器不支持 WebCodecs 音频：iOS 需 26 及以上才支持，且 iOS 上所有浏览器（含 Chrome/Edge）都是同一内核、换了也没用。语音暂不可用，文字和频道照常。';
  }
  if (/^((?!chrome|android|crios|fxios).)*safari/i.test(ua)) {
    return '这个浏览器不支持 WebCodecs 音频：Safari 需 26 及以上才支持，旧版请换 Chrome/Edge 94+ 或 Firefox 130+。语音暂不可用，文字和频道照常。';
  }
  return '这个浏览器不支持 WebCodecs 音频，请用 Chrome/Edge 94+ 或 Firefox 130+；语音暂不可用，文字和频道照常。';
}

type UseVoiceDeps =
  Pick<UseGatewayStateResult, "commitState" | "clientDetected" | "state" | "stateRef" | "gatewayRef"> &
  Pick<UseRecoveryStateResult, "recovery">;

export function useVoice(deps: UseVoiceDeps) {
  const {
    commitState,
    clientDetected,
    state,
    stateRef,
    gatewayRef,
    recovery,
  } = deps;

  const [micOn, setMicOn] = useState(false);

  const [micLevel, setMicLevel] = useState(0);

  const [audioReady, setAudioReady] = useState(false);

  // 音量都是本地增益：上行改编码前的 PCM，下行改每个人的播放节点，服务器不参与
  const [micGain, setMicGain] = useState(() => store.micGain());

  const [outputGain, setOutputGain] = useState(() => store.outputGain());

  const outputGainRef = useRef(outputGain);

  outputGainRef.current = outputGain;

  // 音频设备选择只对桌面客户端生效；浏览器端一律按系统默认，不读写设备偏好。
  const [micDeviceId, setMicDeviceId] = useState(() => (clientDetected ? store.micDeviceId() : ''));

  const [outputDeviceId, setOutputDeviceId] = useState(() =>
    clientDetected ? store.outputDeviceId() : '',
  );

  const micDeviceIdRef = useRef(micDeviceId);

  const outputDeviceIdRef = useRef(outputDeviceId);

  const outputDeviceSupported = useMemo(
    () => clientDetected && audioOutputSelectionSupported(),
    [clientDetected],
  );

  micDeviceIdRef.current = micDeviceId;

  outputDeviceIdRef.current = outputDeviceId;

  // 记住最近一次非零音量：拖到 0 后也可以通过扬声器按钮恢复。
  const lastAudibleOutputGain = useRef(outputGain || 1);

  const [volumes, setVolumes] = useState<Record<string, number>>(() => store.volumes());

  // 说话方式：自动（检测到人声才发）/ 常开 / 按住说话，默认自动，存本地
  const [micMode, setMicModeState] = useState<MicMode>(() => store.micMode());

  const [pttHeld, setPttHeld] = useState(false);

  const pttMode = micMode === 'ptt';

  const setMicMode = useCallback((m: MicMode) => {
    setMicModeState(m);
    store.setMicMode(m);
  }, []);

  // 输入处理开关（回声消除 / 噪声抑制 / 自动增益）：默认全开，存本地。
  const [micProcessing, setMicProcessingState] = useState<MicProcessingOptions>(() =>
    store.micProcessing(),
  );

  const micProcessingRef = useRef(micProcessing);

  micProcessingRef.current = micProcessing;

  const [micStatus, setMicStatusState] = useState<MicRuntimeStatus>(() =>
    idleMicStatus(micProcessing.noiseMode),
  );

  const micStatusRef = useRef(micStatus);

  const setMicStatus = useCallback((next: MicRuntimeStatus) => {
    micStatusRef.current = next;
    setMicStatusState(next);
  }, []);

  const micOp = useRef(0);

  /** 用户是否「希望开麦」：准备期内 micRef 为空但意图仍然有效。 */
  const micWantedRef = useRef(false);

  const micSwitchRef = useRef<MicSwitchContext | null>(null);

  /** 输入静音是否明确由音量归零产生，用于换麦空档判断能否由拉回音量解除。 */
  const micVolumeMutedRef = useRef(false);

  /** 换麦空档中用户把音量从 0 拉回正数后，待有效候选接管再落实的恢复意图。 */
  const pendingGainUnmuteRef = useRef<number | null>(null);

  const micGainRef = useRef(micGain);

  micGainRef.current = micGain;

  const pttHeldRef = useRef(false);

  pttHeldRef.current = pttHeld;

  // 进服/重连开麦行为：两个开关都默认开启（保持原有自动恢复行为）。
  const [autoMicEnabled, setAutoMicEnabledState] = useState(() => store.autoMicEnabled());

  const autoMicEnabledRef = useRef(autoMicEnabled);

  autoMicEnabledRef.current = autoMicEnabled;

  const setAutoMicEnabled = useCallback((enabled: boolean) => {
    autoMicEnabledRef.current = enabled;
    setAutoMicEnabledState(enabled);
    store.setAutoMicEnabled(enabled);
  }, []);

  const [restoreMicState, setRestoreMicStateState] = useState(() => store.restoreMicState());

  const restoreMicStateRef = useRef(restoreMicState);

  restoreMicStateRef.current = restoreMicState;

  const setRestoreMicState = useCallback((enabled: boolean) => {
    restoreMicStateRef.current = enabled;
    setRestoreMicStateState(enabled);
    store.setRestoreMicState(enabled);
  }, []);

  // 谁在说话：从下行语音帧判出来（服务器那套 talk status 不是每个服务器都发）
  const [voiceTalking, setVoiceTalking] = useState<ReadonlySet<number>>(() => new Set<number>());

  const talkingRef = useRef<TalkingTracker | null>(null);

  if (!talkingRef.current) talkingRef.current = new TalkingTracker(setVoiceTalking);

  const talking = talkingRef.current;

  const micSequence = useRef(0);

  const manualMuted = useRef(false);

  const playerRef = useRef<VoicePlayer | null>(null);

  const micRef = useRef<MicSender | null>(null);

  // 麦克风开关、说话方式、按住说话共同决定「这一刻到底发不发」
  useEffect(() => {
    if (!micOn) return;
    micRef.current?.setMode(micMode);
    const allowed = micGain > 0 && (pttMode ? pttHeld : true);
    micRef.current?.setSending(allowed);
  }, [micMode, pttMode, pttHeld, micOn, micGain]);

  // 名单一变就把每个人的音量对齐：新来的按记下的值起步，走掉的顺手收掉
  useEffect(() => {
    const p = playerRef.current;
    if (!state || !p) return;
    const entries: Array<{ id: number; volume: number }> = [];
    eachMember(state.tree, (m) => {
      // 自己说的话不会从网关回来，不用给自己留节点
      if (m.id === state.ownId) return;
      entries.push({ id: m.id, volume: volumes[memberKey(m)] ?? DEFAULT_GAIN });
    });
    p.syncVolumes(entries);
  }, [state, volumes]);

  const ensurePlayer = useCallback(() => {
    if (!playerRef.current) {
      // 亮不亮看解码后的实际音量：开着麦一直发静音帧的人不算在说话
      const player = new VoicePlayer((clientId, level) => {
        if (level > TALK_LEVEL) talking.heard(clientId);
      });
      playerRef.current = player;
      // 建好播放器就按当前扬声器音量与静音态落地：音量为 0 视为静音，否则保持出声。
      player.setOutputVolume(outputGainRef.current);
      player.setMuted(outputGainRef.current === 0);
      // 创建播放器时应用已保存的输出设备；失效时回退系统默认并提示。
      const preferredOutput = outputDeviceIdRef.current;
      if (outputDeviceSupported && preferredOutput) {
        void player.setOutputDevice(preferredOutput).catch(() => {
          outputDeviceIdRef.current = '';
          setOutputDeviceId('');
          store.setOutputDeviceId('');
          Toast.warning('已保存的扬声器不可用，已恢复系统默认');
        });
      }
      setAudioReady(webCodecsAvailable());
    }
    playerRef.current.resume();
    return playerRef.current;
  }, [talking, outputDeviceSupported]);

  // 浏览器的自动播放策略会把手势之前创建的 AudioContext 挂起。用户在页面上的第一次
  // 点击/按键都算手势，统一拿它把播放器唤醒一次，避免「进服后听不到、要先动音量」。
  useEffect(() => {
    const unlock = () => playerRef.current?.resume();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, []);

  /** 按需加载并校验当前版本的 RNNoise WASM；不触发麦克风授权。 */
  const loadRnnoiseForCall = useCallback(async () => {
    if (!RNNOISE_ENABLED) throw new MicError('unsupported', 'AI 降噪未在当前版本开启');
    const supported =
      typeof WebAssembly !== 'undefined' &&
      typeof AudioWorkletNode !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      (typeof window === 'undefined' || window.isSecureContext !== false);
    if (!supported) throw new MicError('unsupported', '当前环境不支持 AI 降噪');
    const loaded = await loadRnnoiseModule(rnnoiseAssetSpec(rnnoiseWasmUrl));
    if (
      loaded.version !== RNNOISE_MANIFEST.version ||
      loaded.abiVersion !== RNNOISE_MANIFEST.abiVersion ||
      loaded.frameSize !== RNNOISE_MANIFEST.frameSize
    ) {
      throw new MicError('abi-mismatch', '降噪组件版本不匹配');
    }
    return { module: loaded.module, version: loaded.version };
  }, []);

  const handleRuntimeMicErrorRef = useRef<(mic: MicSender, code: string, message: string, codec: number, deviceId: string) => void>(() => {});

  /**
   * 打开麦克风并开始发送。silent=true 用于「进服时自动恢复上次开麦状态」：
   * 没有权限或浏览器不支持时静默失败、保持闭麦，不弹 Toast 打扰。
   * 初始化期间捕获器保持禁发，全部守卫安装完成后才按当前说话方式激活。
   */
  const startMicAttempt = useCallback(
    async (
      silent = false,
      deviceIdOverride?: string,
      processingOverride?: MicProcessingOptions,
      since?: number,
      extra: StartMicExtra = {},
    ): Promise<MicStartResult> => {
      const activeSwitch = extra.switchContext;
      const initialState = stateRef.current;
      if (recovery.active || initialState?.phase !== 'connected') return { status: 'cancelled' };
      const currentMic = micRef.current;
      if (currentMic) {
        return activeSwitch ? { status: 'cancelled' } : { status: 'started', mic: currentMic };
      }
      if (
        activeSwitch && (
          micOp.current !== activeSwitch.op ||
          micSwitchRef.current !== activeSwitch ||
          !micWantedRef.current ||
          recovery.generation !== activeSwitch.generation ||
          initialState.ownChannel !== activeSwitch.channel ||
          gatewayRef.current !== activeSwitch.gateway ||
          !activeSwitch.gateway.isOpen
        )
      ) {
        return { status: 'cancelled' };
      }
      const seq = ++micSequence.current;
      const generation = recovery.generation;
      const channel = initialState.ownChannel;
      const runtimeFallbackGateway = gatewayRef.current;
      const baseValid = () => generation === recovery.generation && seq === micSequence.current &&
        !recovery.active && stateRef.current?.phase === 'connected' &&
        (!activeSwitch || (
          micOp.current === activeSwitch.op &&
          micSwitchRef.current === activeSwitch &&
          gatewayRef.current === activeSwitch.gateway &&
          activeSwitch.gateway.isOpen
        )) &&
        (!extra.requireNativeConfirmed || (gatewayRef.current === runtimeFallbackGateway && !!runtimeFallbackGateway?.isOpen)) &&
        stateRef.current?.ownChannel === channel && (since === undefined ||
          (mayResumeMic(since) && autoMicEnabledRef.current && restoreMicStateRef.current));
      const valid = () => baseValid() && micWantedRef.current;
      // 自动恢复开麦时，只有麦克风权限已经授权才真正去开，避免页面一加载就弹权限框
      if (silent && deviceIdOverride === undefined && !extra.skipSilentPermission) {
        try {
          const status = await navigator.permissions.query({ name: 'microphone' as unknown as PermissionName });
          if (status.state !== 'granted') return { status: 'failed', code: 'permission-denied' };
        } catch {
          return { status: 'failed', code: 'permission-denied' };
        }
      }
      if (!baseValid()) return { status: 'cancelled' };
      if (!activeSwitch) micWantedRef.current = true;
      if (!valid()) return { status: 'cancelled' };
      if (!micCodecAvailable()) {
        if (!silent) showError(webCodecsUnsupportedTip());
        if (!activeSwitch) micWantedRef.current = false;
        return { status: 'failed', code: 'unsupported' };
      }
      const s = stateRef.current;
      const codec = s ? (findChannel(s.tree, s.ownChannel)?.codec ?? 4) : 4;
      const deviceId = deviceIdOverride ?? (clientDetected ? micDeviceIdRef.current : '');
      const target = normalizeMicProcessing(processingOverride ?? micProcessingRef.current);
      const preferredMode: NoiseMode = extra.preferredMode ?? target.noiseMode;
      let effective: MicProcessingOptions = { ...target };
      let rnnoise: { module: WebAssembly.Module; version: string } | undefined;
      let fallbackReason: MicErrorCode | null = extra.fallbackReason ?? null;
      let requireNativeConfirmed = !!extra.requireNativeConfirmed;
      let mic: MicSender | null = null;
      const fallbackToNative = (code: MicErrorCode) => {
        effective = { ...target, noiseMode: 'native' };
        rnnoise = undefined;
        fallbackReason = code;
        requireNativeConfirmed = true;
        if (!silent) Toast.warning(`${describeMicErrorCode(code, 'rnnoise')}，本次已切回浏览器降噪`);
      };
      const attemptStart = async (
        proc: MicProcessingOptions,
        rn: { module: WebAssembly.Module; version: string } | undefined,
        dev: string,
      ) => {
        const candidate = new MicSender();
        const g = gatewayRef.current;
        const onFrame = (opus: Uint8Array) => {
          if (micRef.current === candidate && gatewayRef.current === g && !recovery.active &&
              stateRef.current?.phase === 'connected' && !stateRef.current.inputMuted)
            g?.voice(codec, opus);
        };
        const onLevel = (level: number) => {
          if (micRef.current === candidate) setMicLevel(level);
        };
        const onError = (code: string, message: string) => {
          if (micRef.current !== candidate) return;
          handleRuntimeMicErrorRef.current(candidate, code, message, codec, dev);
        };
        try {
          const info = await candidate.start(onFrame, onLevel, dev, proc, { rnnoise: rn, onError });
          return { mic: candidate, info };
        } catch (e) {
          candidate.stop();
          throw e;
        }
      };

      let stoppedOwnedCandidate = false;
      const stopOwnedCandidate = () => {
        if (!mic || stoppedOwnedCandidate) return;
        stoppedOwnedCandidate = true;
        mic.stop();
        if (micRef.current === mic) {
          micRef.current = null;
          setMicOn(false);
          setMicLevel(0);
        }
      };

      try {
        if (effective.noiseMode === 'rnnoise') {
          setMicStatus({ phase: 'preparing', preferredMode, effectiveMode: null, reason: null, surface: 'call' });
          try {
            rnnoise = await loadRnnoiseForCall();
            if (!valid()) return { status: 'cancelled' };
          } catch (e) {
            if (!valid()) return { status: 'cancelled' };
            const code = (errorCodeOf(e) ?? classifyMicError(e, 'model')) as MicErrorCode;
            if (code === 'cancelled') {
              if (!activeSwitch) micWantedRef.current = false;
              return { status: 'failed', code };
            }
            fallbackToNative(code);
            setMicStatus({ phase: 'preparing', preferredMode, effectiveMode: 'native', reason: code, surface: 'call' });
          }
        }
        let started: { mic: MicSender; info: Awaited<ReturnType<MicSender['start']>> };
        try {
          try {
            started = await attemptStart(effective, rnnoise, deviceId);
          } catch (e) {
            if (!valid()) return { status: 'cancelled' };
            const code = (errorCodeOf(e) ?? classifyMicError(e, 'device')) as MicErrorCode;
            // AI 采集时无法确认/关闭浏览器降噪：同设备回退一次浏览器降噪，不改所选设备。
            if (effective.noiseMode === 'rnnoise' && (code === 'native-ns-conflict' || code === 'native-ns-unverified')) {
              fallbackToNative(code);
              started = await attemptStart(effective, undefined, deviceId);
            } else if ((code === 'device-missing' || code === 'device-busy') && deviceId && deviceIdOverride === undefined) {
              // 只有「使用已保存设备」的真实设备故障才回退系统默认；模型错误不清设备。
              started = await attemptStart(effective, rnnoise, '');
              micDeviceIdRef.current = '';
              setMicDeviceId('');
              store.setMicDeviceId('');
              Toast.warning('已保存的麦克风不可用，已恢复系统默认');
            } else {
              throw e;
            }
          }
          if (!valid() || !gatewayRef.current?.isOpen ||
              (activeSwitch && gatewayRef.current !== activeSwitch.gateway)) {
            started.mic.stop();
            return { status: 'cancelled' };
          }
          mic = started.mic;
          if (!mic.healthy) throw new MicError('processor-error', '麦克风处理已失效');
          const info = started.info;
          if (requireNativeConfirmed && (info.effectiveMode !== 'native' || info.noiseReport !== 'on')) {
            throw new MicError('native-ns-unverified', '无法确认浏览器降噪已开启');
          }
          if (micRef.current && micRef.current !== mic) {
            mic.stop();
            return { status: 'cancelled' };
          }
          micRef.current = mic;
          setMicOn(true);
          if (activeSwitch && pendingGainUnmuteRef.current === activeSwitch.op) {
            pendingGainUnmuteRef.current = null;
            const s0 = stateRef.current;
            if (micWantedRef.current && micGainRef.current > 0 && micVolumeMutedRef.current &&
                s0?.inputMuted && gatewayRef.current === activeSwitch.gateway && gatewayRef.current.isOpen) {
              const st = { ...s0, inputMuted: false };
              commitState(st);
              gatewayRef.current.setMuted(false, st.outputMuted);
              store.setMutePref(false, st.outputMuted);
              micVolumeMutedRef.current = false;
            }
          }
          // 普通开麦按当前音量补齐输入静音差异；换麦由整次操作决定，不能在这里擅自解除静音。
          if (!activeSwitch && !extra.preserveInputMute) {
            const s0 = stateRef.current;
            if (s0) {
              if (micGainRef.current > 0) {
                if (s0.inputMuted) {
                  gatewayRef.current?.setMuted(false, s0.outputMuted);
                  const st = { ...s0, inputMuted: false };
                  commitState(st);
                  store.setMutePref(false, st.outputMuted);
                  micVolumeMutedRef.current = false;
                }
              } else if (!s0.inputMuted) {
                const st = { ...s0, inputMuted: true };
                commitState(st);
                gatewayRef.current?.setMuted(true, st.outputMuted);
                store.setMutePref(true, st.outputMuted);
                micVolumeMutedRef.current = true;
              }
            }
          }
          // 记住的音量在开麦时补上，不然要再拖一次滑块才生效
          mic.setVolume(micGainRef.current);
          const mode = store.micMode();
          mic.setMode(mode);
          pttHeldRef.current = false;
          setPttHeld(false);
          mic.setSending(mode !== 'ptt' && micGainRef.current > 0);
          if (fallbackReason || effective.noiseMode !== preferredMode) {
            setMicStatus({
              phase: 'fallback',
              preferredMode,
              effectiveMode: info.effectiveMode,
              reason: fallbackReason,
              surface: 'call',
            });
          } else {
            const eff: NoiseMode =
              info.effectiveMode === 'native' && (info.noiseReport === 'off' || info.noiseReport === 'unsupported')
                ? 'off'
                : info.effectiveMode;
            const reason: MicErrorCode | null =
              info.effectiveMode !== 'native'
                ? null
                : info.noiseReport === 'unreported'
                  ? 'native-ns-unverified'
                  : info.noiseReport === 'off' || info.noiseReport === 'unsupported'
                    ? 'native-ns-conflict'
                    : null;
            setMicStatus({ phase: 'active', preferredMode, effectiveMode: eff, reason, surface: 'call' });
          }
          return { status: 'started', mic };
        } catch (e) {
          stopOwnedCandidate();
          if (!valid()) return { status: 'cancelled' };
          throw e;
        }
      } catch (e) {
        stopOwnedCandidate();
        if (!valid()) return { status: 'cancelled' };
        const code = (errorCodeOf(e) ?? classifyMicError(e, 'device')) as MicErrorCode;
        if (activeSwitch) return { status: 'failed', code };
        micWantedRef.current = false;
        micVolumeMutedRef.current = false;
        pendingGainUnmuteRef.current = null;
        const msg = e instanceof Error ? e.message : String(e);
        if (!silent && code !== 'cancelled') {
          if (code === 'permission-denied') showError('没有麦克风权限');
          else if (code === 'native-ns-conflict' || code === 'native-ns-unverified') {
            showError(`${describeMicErrorCode(code, 'rnnoise')}，麦克风已关闭`);
          } else if (code === 'unsupported') showError(msg || '当前环境不支持麦克风语音');
          else if (effective.noiseMode === 'rnnoise' && (code === 'abi-mismatch' || code === 'wasm-invalid')) {
            showError('降噪组件版本不匹配，请刷新页面后重试');
          } else showError(`麦克风打不开：${msg}`);
        }
        if (!micRef.current) {
          micWantedRef.current = false;
          setMicOn(false);
          setMicLevel(0);
          setPttHeld(false);
          const s1 = stateRef.current;
          gatewayRef.current?.setMuted(true, s1?.outputMuted ?? false);
          if (s1) {
            const st = { ...s1, inputMuted: true };
            commitState(st);
            store.setMutePref(true, s1.outputMuted);
          }
          setMicStatus({ phase: 'failed', preferredMode, effectiveMode: null, reason: code, surface: 'call' });
        }
        return { status: 'failed', code };
      }
    },
    [stateRef, recovery.active, recovery.generation, gatewayRef, clientDetected, setMicStatus, loadRnnoiseForCall, commitState],
  );

  const startMic = useCallback(
    async (
      silent = false,
      deviceIdOverride?: string,
      processingOverride?: MicProcessingOptions,
      since?: number,
      extra: StartMicExtra = {},
    ): Promise<boolean> => {
      const result = await startMicAttempt(silent, deviceIdOverride, processingOverride, since, extra);
      return result.status === 'started';
    },
    [startMicAttempt],
  );

  /** 麦克风音量：改采集增益，开麦后立刻生效，并记住下次。 */
  const changeMicGain = useCallback((v: number) => {
    const g = clampGain(v);
    micGainRef.current = g;
    setMicGain(g);
    store.setMicGain(g);
    micRef.current?.setVolume(g);
    if (g === 0) micRef.current?.setSending(false);
    else if (micRef.current && (store.micMode() !== 'ptt' || pttHeldRef.current)) {
      micRef.current.setSending(true);
    }
    // 用户第一次拖音量也是一次手势，顺手把被浏览器挂起的播放器唤醒
    playerRef.current?.resume();
    // 音量即静音：拖到 0 就告诉服务器「我静音了」，拉回来自动解除。
    const s = stateRef.current;
    if (recovery.active && !g) recovery.mute();
    const activeSwitch = micSwitchRef.current;
    const gateway = gatewayRef.current;
    const switchingGap = !!activeSwitch &&
      activeSwitch.op === micOp.current &&
      micSwitchRef.current === activeSwitch &&
      micWantedRef.current &&
      !recovery.active &&
      activeSwitch.generation === recovery.generation &&
      gateway === activeSwitch.gateway &&
      !!gateway?.isOpen &&
      s?.phase === 'connected' &&
      s.ownChannel === activeSwitch.channel &&
      !micRef.current;
    if (switchingGap && activeSwitch) {
      if (g > 0) {
        if (s?.inputMuted && micWantedRef.current && micVolumeMutedRef.current) {
          // 候选尚未接管时先记住“用户已把音量拉回”，接管后再同步服务器与偏好。
          pendingGainUnmuteRef.current = activeSwitch.op;
        } else {
          pendingGainUnmuteRef.current = null;
        }
        return;
      }
      pendingGainUnmuteRef.current = null;
      if (s && !s.inputMuted) {
        const st = { ...s, inputMuted: true };
        commitState(st);
        gateway?.setMuted(true, st.outputMuted);
        store.setMutePref(true, st.outputMuted);
        micVolumeMutedRef.current = true;
      }
      return;
    }
    const wantMuted = g === 0 || !micRef.current;
    if (s && s.inputMuted !== wantMuted) {
      const st = { ...s, inputMuted: wantMuted };
      commitState(st);
      gatewayRef.current?.setMuted(wantMuted, st.outputMuted);
      store.setMutePref(wantMuted, st.outputMuted);
      micVolumeMutedRef.current = wantMuted && g === 0;
    }
  }, [commitState, gatewayRef, recovery, stateRef]);

  /** 扬声器总音量：改下行总线增益，立刻生效，并记住下次。 */
  const changeOutputGain = useCallback((v: number) => {
    const g = clampGain(v);
    if (g > 0) lastAudibleOutputGain.current = g;
    outputGainRef.current = g;
    setOutputGain(g);
    store.setOutputGain(g);
    playerRef.current?.resume();
    playerRef.current?.setOutputVolume(g);
    // 音量即静音：拖到 0 本地静音，拉回来自动解除（以音量为准）。
    const muted = g === 0;
    playerRef.current?.setMuted(muted);
    const s = stateRef.current;
    if (s && s.outputMuted !== muted) {
      const st = { ...s, outputMuted: muted };
      commitState(st);
      gatewayRef.current?.setMuted(st.inputMuted, muted);
      store.setMutePref(st.inputMuted, muted);
    }
  }, [commitState, gatewayRef, stateRef]);

  /**
   * 切换麦克风设备：未开麦只保存偏好；开麦中停旧启新，保留开麦状态与语音设置。
   * 新设备打不开就恢复原设备，再失败则闭麦并提示，避免静默失声。
   */
  const changeMicDevice = useCallback(
    async (rawId: string) => {
      if (!clientDetected) return;
      const next = rawId.trim();
      const prev = micDeviceIdRef.current;
      const hadActiveMic = !!micRef.current;
      const activeSwitchBefore = micSwitchRef.current;
      const carriedGainUnmute =
        activeSwitchBefore !== null && pendingGainUnmuteRef.current === activeSwitchBefore.op;
      const preparingFirstMic = !hadActiveMic && micWantedRef.current;
      if (next === prev && !activeSwitchBefore && !preparingFirstMic) return;
      if (!micRef.current && !micWantedRef.current) {
        if (micSwitchRef.current) {
          micOp.current++;
          micSequence.current++;
          micSwitchRef.current = null;
          pendingGainUnmuteRef.current = null;
          micVolumeMutedRef.current = false;
        }
        micDeviceIdRef.current = next;
        setMicDeviceId(next);
        store.setMicDeviceId(next);
        return;
      }
      const gateway = gatewayRef.current;
      const s = stateRef.current;
      if (!gateway?.isOpen || !s || s.phase !== 'connected') return;
      const op = ++micOp.current;
      micSequence.current++;
      if (!hadActiveMic && !activeSwitchBefore) {
        setMicOn(false);
        setMicLevel(0);
        pttHeldRef.current = false;
        setPttHeld(false);
        const opened = await startMicAttempt(true, next);
        if (op !== micOp.current || opened.status === 'cancelled') return;
        if (opened.status === 'started' && opened.mic === micRef.current && next !== prev) {
          micDeviceIdRef.current = next;
          setMicDeviceId(next);
          store.setMicDeviceId(next);
        }
        return;
      }
      const switchContext: MicSwitchContext = {
        op,
        gateway,
        channel: s.ownChannel,
        generation: recovery.generation,
      };
      const ownsSwitch = () => {
        const currentGateway = gatewayRef.current;
        const currentState = stateRef.current;
        return op === micOp.current &&
          micSwitchRef.current === switchContext &&
          micWantedRef.current &&
          !recovery.active &&
          recovery.generation === switchContext.generation &&
          currentGateway === switchContext.gateway &&
          !!currentGateway?.isOpen &&
          currentState?.phase === 'connected' &&
          currentState.ownChannel === switchContext.channel;
      };
      micSwitchRef.current = switchContext;
      pendingGainUnmuteRef.current = carriedGainUnmute ? op : null;
      const previousMic = micRef.current;
      micRef.current = null;
      previousMic?.stop();
      setMicOn(false);
      setMicLevel(0);
      pttHeldRef.current = false;
      setPttHeld(false);

      try {
        const first = await startMicAttempt(true, next, undefined, undefined, { switchContext });
        if (!ownsSwitch()) return;
        if (first.status === 'cancelled') return;
        if (first.status === 'started') {
          if (first.mic !== micRef.current) return;
          if (next !== prev) {
            micDeviceIdRef.current = next;
            setMicDeviceId(next);
            store.setMicDeviceId(next);
          }
          return;
        }
        if (!ownsSwitch()) return;

        const restored = await startMicAttempt(true, prev, undefined, undefined, { switchContext });
        if (!ownsSwitch()) return;
        if (restored.status === 'cancelled') return;
        if (restored.status === 'started') {
          if (restored.mic !== micRef.current) return;
          showError('麦克风切换失败，已恢复原设备');
          return;
        }
        if (!ownsSwitch() || micRef.current) return;

        micWantedRef.current = false;
        pendingGainUnmuteRef.current = null;
        micVolumeMutedRef.current = false;
        setMicOn(false);
        setMicLevel(0);
        pttHeldRef.current = false;
        setPttHeld(false);
        const latest = stateRef.current;
        if (latest && !latest.inputMuted) {
          const st = { ...latest, inputMuted: true };
          commitState(st);
          gateway.setMuted(true, st.outputMuted);
          store.setMutePref(true, st.outputMuted);
        }
        setMicStatus({
          phase: 'failed',
          preferredMode: normalizeMicProcessing(micProcessingRef.current).noiseMode,
          effectiveMode: null,
          reason: restored.code,
          surface: 'call',
        });
        showError('麦克风切换失败，已关闭麦克风');
      } finally {
        if (micSwitchRef.current === switchContext) micSwitchRef.current = null;
        if (pendingGainUnmuteRef.current === op) pendingGainUnmuteRef.current = null;
      }
    },
    [clientDetected, commitState, gatewayRef, recovery.active, recovery.generation, setMicStatus, startMicAttempt, stateRef],
  );

  /**
   * 统一保存输入处理（AEC / AGC / 降噪方式）。闭麦时只保存；
   * 开麦中切换到 AI 先在不影响旧图的前提下加载模型，预检通过后再切换。
   */
  const changeMicProcessing = useCallback(
    async (input: MicProcessingOptions) => {
      const next = normalizeMicProcessing(input);
      const prev = micProcessingRef.current;
      if (
        prev.echoCancellation === next.echoCancellation &&
        prev.autoGainControl === next.autoGainControl &&
        prev.noiseMode === next.noiseMode
      ) {
        return;
      }
      const saved = store.setMicProcessing(next);
      micProcessingRef.current = next;
      setMicProcessingState(next);
      if (!saved) Toast.warning('本次已应用，设置未能保存');
      if (!micRef.current && !micWantedRef.current) {
        setMicStatus(idleMicStatus(next.noiseMode));
        return;
      }
      const op = ++micOp.current;
      micSequence.current++;
      const deviceId = clientDetected ? micDeviceIdRef.current : '';
      if (next.noiseMode === 'rnnoise') {
        setMicStatus({
          phase: 'preparing',
          preferredMode: 'rnnoise',
          effectiveMode: prev.noiseMode,
          reason: null,
          surface: 'call',
        });
        try {
          await loadRnnoiseForCall();
        } catch (e) {
          if (op !== micOp.current) return;
          const code = (errorCodeOf(e) ?? classifyMicError(e, 'model')) as MicErrorCode;
          if (code === 'cancelled') return;
          // 旧图（若仍在）保持原样；不额外申请麦克风，不覆盖用户刚选的 AI 偏好。
          setMicStatus({
            phase: 'fallback',
            preferredMode: 'rnnoise',
            effectiveMode: prev.noiseMode,
            reason: code,
            surface: 'call',
          });
          showError(
            `${describeMicErrorCode(code, 'rnnoise')}${
              prev.noiseMode === 'native'
                ? '，当前仍使用浏览器降噪'
                : prev.noiseMode === 'off'
                  ? '，当前仍关闭降噪'
                  : ''
            }`,
          );
          return;
        }
        if (op !== micOp.current) return;
        if (!micRef.current && !micWantedRef.current) {
          setMicStatus(idleMicStatus(next.noiseMode));
          return;
        }
      }
      micRef.current?.stop();
      micRef.current = null;
      const ok = await startMic(true, deviceId, next, undefined, { preserveInputMute: true });
      if (op !== micOp.current) return;
      if (!ok && !micRef.current) {
        // startMic 已经把实际状态置为 failed 并安全闭麦；不擅自重启 AI。
        setMicOn(false);
      }
    },
    [clientDetected, loadRnnoiseForCall, setMicStatus, startMic],
  );

  /**
   * 运行中处理器/编码器故障：MicSender 已同步禁发并作废旧批次。
   * AI 处理异常时只尝试一次同设备的浏览器降噪（必须核验为开启），否则保持闭麦；
   * 编码器错误直接闭麦，不切换降噪模式。
   */
  const handleRuntimeMicError = useCallback(
    (failedMic: MicSender, code: string, _message: string, _codec: number, deviceId: string) => {
      if (micRef.current !== failedMic) return;
      const preferred = micProcessingRef.current.noiseMode;
      const op = ++micOp.current;
      micSequence.current++;
      const shouldFallback = stopAndShouldFallbackToNative(failedMic, code, preferred);
      micRef.current = null;
      if (shouldFallback) {
        setMicStatus({
          phase: 'preparing',
          preferredMode: 'rnnoise',
          effectiveMode: 'native',
          reason: 'processor-error',
          surface: 'call',
        });
        const nativeProcessing: MicProcessingOptions = {
          ...micProcessingRef.current,
          noiseMode: 'native',
        };
        const fallbackGateway = gatewayRef.current;
        const fallbackChannel = stateRef.current?.ownChannel;
        const fallbackGeneration = recovery.generation;
        const fallback = startMic(true, deviceId, nativeProcessing, undefined, {
          preferredMode: 'rnnoise',
          fallbackReason: 'processor-error',
          requireNativeConfirmed: true,
          preserveInputMute: true,
        });
        const fallbackSequence = micSequence.current;
        void fallback.then((ok) => {
          if (op !== micOp.current || fallbackSequence !== micSequence.current ||
              fallbackGateway !== gatewayRef.current || !fallbackGateway?.isOpen ||
              fallbackGeneration !== recovery.generation || recovery.active ||
              fallbackChannel !== stateRef.current?.ownChannel ||
              stateRef.current?.phase !== 'connected') return;
          if (ok) showError('AI 降噪处理异常，本次已切回浏览器降噪');
          else if (!micRef.current && micStatusRef.current.phase === 'failed') showError('AI 降噪处理异常，无法安全回退，麦克风已关闭');
        });
        return;
      }
      if (micRef.current) return;
      micWantedRef.current = false;
      setMicOn(false);
      setMicLevel(0);
      setPttHeld(false);
      const s = stateRef.current;
      gatewayRef.current?.setMuted(true, s?.outputMuted ?? false);
      if (s) {
        const st = { ...s, inputMuted: true };
        commitState(st);
        store.setMutePref(true, st.outputMuted);
      }
      const failure: MicErrorCode = code === 'encoder-error' ? 'encoder-error' : 'processor-error';
      setMicStatus({
        phase: 'failed',
        preferredMode: preferred,
        effectiveMode: null,
        reason: failure,
        surface: 'call',
      });
      showError(describeMicErrorCode(failure, preferred));
    },
    [commitState, gatewayRef, recovery.active, recovery.generation, setMicStatus, startMic, stateRef],
  );

  handleRuntimeMicErrorRef.current = (mic, code, message, codec, deviceId) => {
    handleRuntimeMicError(mic, code, message, codec, deviceId);
  };

  /** 主动重试 AI：仅当麦克风仍处于开麦意图时按最新偏好重建；闭麦时等下次开麦自然重试。 */
  const retryMic = useCallback(() => {
    const hadMic = !!micRef.current || micWantedRef.current;
    const op = ++micOp.current;
    micSequence.current++;
    micRef.current?.stop();
    micRef.current = null;
    const deviceId = clientDetected ? micDeviceIdRef.current : '';
    void startMic(hadMic, deviceId, micProcessingRef.current, undefined, { preserveInputMute: true }).then((ok) => {
      if (op !== micOp.current) return;
      if (!ok && !micRef.current) setMicOn(false);
    });
  }, [clientDetected, startMic]);

  /** 切换扬声器设备：保存偏好并立即应用到播放器；失败保持原设备并提示。 */
  const changeOutputDevice = useCallback(
    async (rawId: string) => {
      if (!clientDetected) return;
      const next = rawId.trim();
      if (next === outputDeviceIdRef.current) return;
      if (!outputDeviceSupported) {
        // 环境不支持切换时仍允许把失效的旧设备记录清回系统默认。
        if (next === '') {
          outputDeviceIdRef.current = '';
          setOutputDeviceId('');
          store.setOutputDeviceId('');
          return;
        }
        Toast.warning('当前环境不支持切换扬声器设备');
        return;
      }
      const player = playerRef.current;
      if (player) {
        try {
          await player.setOutputDevice(next);
        } catch (e) {
          showError(`切换扬声器失败：${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
      outputDeviceIdRef.current = next;
      setOutputDeviceId(next);
      store.setOutputDeviceId(next);
    },
    [clientDetected, outputDeviceSupported],
  );

  /** 个人音量：按 uid 记住，他换频道、重连回来还是这个音量。 */
  const changeMemberVolume = useCallback((member: Member, v: number) => {
    const g = clampGain(v);
    const key = memberKey(member);
    playerRef.current?.setVolume(member.id, g);
    setVolumes((prev) => {
      const next = { ...prev, [key]: g };
      store.setVolumes(next);
      return next;
    });
  }, []);

  const toggleOutput = useCallback(() => {
    const s = stateRef.current;
    if (!s) return;
    if (s.outputMuted || outputGainRef.current === 0) {
      // 按钮静音不覆盖保存的音量；如果滑块本身已归零，则恢复最近的非零值。
      changeOutputGain(outputGainRef.current || lastAudibleOutputGain.current);
      return;
    }
    lastAudibleOutputGain.current = outputGainRef.current;
    gatewayRef.current?.setMuted(s.inputMuted, true);
    playerRef.current?.setMuted(true);
    const st = { ...s, outputMuted: true };
    commitState(st);
    store.setMutePref(st.inputMuted, true);
  }, [changeOutputGain, commitState, gatewayRef, stateRef]);

  const toggleInput = useCallback(async () => {
    if (recovery.active) return recovery.mute();
    if (micOn || micRef.current || micWantedRef.current) {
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
      // 告诉服务器「我静音了」，这样官方客户端（TS5/TS6）里也会显示麦克风静音图标
      const s = stateRef.current;
      gatewayRef.current?.setMuted(true, s?.outputMuted ?? false);
      if (s) {
        const st = { ...s, inputMuted: true };
        commitState(st);
        // 记住「现在是闭麦」，下次短暂退出再进来照此恢复
        store.setMutePref(true, st.outputMuted);
      }
      return;
    }
    await startMic(false);
  }, [recovery, micOn, startMic, setMicStatus, stateRef, gatewayRef, commitState]);

  // 桌面客户端托盘/全局快捷键发来的命令，复用页面内同一套麦克风与按住说话逻辑。
  useEffect(() => {
    if (!clientDetected) return;
    const onClientCommand = (event: Event) => {
      const detail = (event as CustomEvent<ClientCommandDetail>).detail;
      if (!detail || typeof detail !== 'object') return;
      if (detail.action === 'toggle-mute') {
        void toggleInput();
        return;
      }
      if (detail.action === 'push-to-talk') {
        if (detail.pressed === true) {
          if (pttMode && micOn && micRef.current) {
            setPttHeld(true);
          } else if (!micOn) {
            Toast.info({ content: '按住说话需要先开启麦克风', duration: 3 });
          } else {
            Toast.info({ content: '请先在设置 → 语音中切换到「按住说话」', duration: 3 });
          }
        } else {
          setPttHeld(false);
        }
      }
    };
    window.addEventListener(CLIENT_COMMAND_EVENT, onClientCommand);
    return () => window.removeEventListener(CLIENT_COMMAND_EVENT, onClientCommand);
  }, [clientDetected, toggleInput, pttMode, micOn]);

  // 自己这一侧：麦克风开着、这一刻真的在发（按住说话得按着）、电平够响。
  // 下行收不到自己的帧（服务器不回传），所以自己只能靠采集电平来亮。
  const ownTalking = micOn && (!pttMode || pttHeld) && micLevel > TALK_LEVEL;

  const holdPtt = useCallback((held: boolean) => {
    const next = held && !!micRef.current && !recovery.active;
    pttHeldRef.current = next;
    // 松键时同步关闭本地发送许可，不能等下一次 React 渲染的 effect。
    if (!next) micRef.current?.setSending(false);
    else if (micRef.current) micRef.current.setSending(micGainRef.current > 0);
    setPttHeld(next);
  }, [recovery]);
  // 卸载时关闭最新采集和播放实例，而非挂载时的旧引用。
  const disposeVoice = useCallback(() => {
    micRef.current?.stop();
    playerRef.current?.close();
  }, []);
  const voiceHandlers: VoiceHandlers = {
    onVoice: (codec, clientId, opus) => {
          // 空帧是「说完了」：立刻熄灯，不用等超时。非空帧交给播放器按实际音量判断
          if (opus.length === 0) talking.quiet(clientId);
          playerRef.current?.play(clientId, codec, opus);
        },
  };


  return {
    voiceHandlers,
    disposeVoice,
    micOn,
    setMicOn,
    micLevel,
    setMicLevel,
    audioReady,
    micGain,
    outputGain,
    outputGainRef,
    micDeviceId,
    outputDeviceId,
    outputDeviceSupported,
    volumes,
    micMode,
    pttHeld,
    setPttHeld,
    setMicMode,
    micProcessing,
    micProcessingRef,
    micStatus,
    setMicStatus,
    micOp,
    micWantedRef,
    micSwitchRef,
    micVolumeMutedRef,
    pendingGainUnmuteRef,
    autoMicEnabled,
    autoMicEnabledRef,
    setAutoMicEnabled,
    restoreMicState,
    restoreMicStateRef,
    setRestoreMicState,
    voiceTalking,
    talking,
    micSequence,
    manualMuted,
    playerRef,
    micRef,
    ensurePlayer,
    startMic,
    changeMicGain,
    changeOutputGain,
    changeMicDevice,
    changeMicProcessing,
    retryMic,
    changeOutputDevice,
    changeMemberVolume,
    toggleOutput,
    toggleInput,
    ownTalking,
    holdPtt,
  };
}

export type UseVoiceResult = ReturnType<typeof useVoice>;
