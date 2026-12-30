import { useEffect, useRef } from 'react';

export function useTransferSignal(token: string, channel: number) {
  const signal = useRef<AbortSignal>();
  useEffect(() => {
    const controller = new AbortController();
    signal.current = controller.signal;
    return () => controller.abort();
  }, [token, channel]);
  return signal;
}
