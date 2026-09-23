import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@shared/types';

export type DeviceLoginState =
  | { phase: 'loading' }
  | { phase: 'ready'; userCode: string; url: string }
  | { phase: 'denied' }
  | { phase: 'unavailable' }
  | { phase: 'approved' };

const DENIED_PAUSE_MS = 3_000;
const MAX_POLL_ERRORS = 3;

/** Drives "sign in with your phone": holds a live device code, polls main on the server's
 *  interval, rolls to a fresh code on expiry/denial, and reports approval once. The
 *  device_code itself never reaches the renderer (see main/auth.ts). */
export function useDeviceLogin(onApproved: (s: Session) => void): { state: DeviceLoginState; retry: () => void } {
  const [state, setState] = useState<DeviceLoginState>({ phase: 'loading' });
  const [generation, setGeneration] = useState(0);
  const approvedRef = useRef(onApproved);
  useEffect(() => {
    approvedRef.current = onApproved;
  }, [onApproved]);

  useEffect(() => {
    const api = window.loadkit;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let errors = 0;
    const later = (fn: () => void, ms: number) => { timer = setTimeout(fn, ms); };

    async function start() {
      if (stopped) return;
      setState({ phase: 'loading' });
      const next = await api.startDeviceLogin();
      if (stopped) return;
      if (!next) return setState({ phase: 'unavailable' });
      errors = 0;
      setState({ phase: 'ready', userCode: next.userCode, url: next.verificationUriComplete });
      later(poll, next.interval * 1000);
    }

    async function poll() {
      if (stopped) return;
      const res = await api.pollDeviceLogin();
      if (stopped) return;
      switch (res.status) {
        case 'pending': errors = 0; return later(poll, res.interval * 1000);
        case 'approved': setState({ phase: 'approved' }); return approvedRef.current(res.session);
        case 'expired': return void start();
        case 'denied': setState({ phase: 'denied' }); return later(() => void start(), DENIED_PAUSE_MS);
        case 'error':
          if (++errors >= MAX_POLL_ERRORS) return setState({ phase: 'unavailable' });
          return later(poll, 5_000);
      }
    }

    void start();
    return () => { stopped = true; clearTimeout(timer); void api.cancelDeviceLogin(); };
  }, [generation]);

  const retry = useCallback(() => setGeneration((g) => g + 1), []);
  return { state, retry };
}
