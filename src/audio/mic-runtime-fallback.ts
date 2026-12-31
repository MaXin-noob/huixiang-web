import type { NoiseMode } from './mic-processing.ts';

export function stopAndShouldFallbackToNative(
  failedMic: { readonly effectiveMode: NoiseMode | null; stop(): void },
  code: string,
  preferred: NoiseMode,
): boolean {
  // stop() synchronously clears effectiveMode; snapshot the failed instance first.
  const failedMode = failedMic.effectiveMode;
  failedMic.stop();
  return code === 'processor-error' && preferred === 'rnnoise' && failedMode === 'rnnoise';
}
