import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import QRCode from 'qrcode';
import type { SteamLibraryState } from '@shared/steam';
import { steamRowProps, type SteamAttempt } from '../lib/steamRow';
import { StoreRow, storeFocusTarget } from './StoreRow';

const FOCUS_KEY = 'steam';

export function SteamAccountRow({ mode, syncEnabled, resumeTick, autoFocusPrimary }: {
  mode: 'desktop' | 'big-picture'; syncEnabled: boolean; resumeTick: number; autoFocusPrimary?: boolean;
}) {
  const [library, setLibrary] = useState<SteamLibraryState | null>(null);
  const [attempt, setAttempt] = useState<SteamAttempt | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const operation = useRef(false);
  const activeAttempt = useRef<string | null>(null);
  const changed = useRef(false);
  const api = window.loadkit?.steam;
  const connectionUnavailable = !api || library?.source === 'unavailable' || (!library && !!error);
  const notConfigured = library?.source === 'live' && library.configured === false;
  useEffect(() => {
    mounted.current = true;
    api?.getLibrary().then((state) => { if (mounted.current) setLibrary(state); })
      .catch(() => { if (mounted.current) setError('Steam connection is unavailable. Try again later.'); });
    return () => {
      mounted.current = false;
      if (activeAttempt.current) void api?.cancelLink(activeAttempt.current).catch(() => {});
    };
  }, [api]);

  // One poll at a time, bounded by the capability expiry and a five-minute local ceiling.
  useEffect(() => {
    if (!api || !attempt || attempt.status !== 'pending') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const id = attempt.id;
    const deadline = Math.min(Date.parse(attempt.expiresAt), Date.now() + 5 * 60_000);
    const poll = async () => {
      if (cancelled || activeAttempt.current !== id) return;
      if (!Number.isFinite(deadline) || Date.now() >= deadline) {
        setAttempt((current) => current?.id === id ? { ...current, status: 'expired' } : current);
        return;
      }
      try {
        const result = await api.getLink(id);
        if (cancelled || activeAttempt.current !== id) return;
        setError(null);
        if (result.status !== 'pending') { setAttempt((current) => current?.id === id ? { ...current, ...result } : current); return; }
      } catch {
        if (cancelled) return;
        setError('Could not check Steam sign-in. Retrying until this link expires.');
      }
      timer = setTimeout(poll, 2_000);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [api, attempt?.id, attempt?.status, attempt?.expiresAt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    if (mode === 'big-picture' && attempt?.status === 'pending') {
      void QRCode.toDataURL(attempt.url, { width: 320, margin: 2 }).then((url) => { if (!cancelled) setQr(url); })
        .catch(() => { if (!cancelled) setError('Could not display the QR code. Cancel and try again.'); });
    }
    return () => { cancelled = true; };
  }, [mode, attempt?.url, attempt?.status]);

  // Turning sync back on re-reads the library.
  useEffect(() => {
    if (!resumeTick || !api) return;
    void api.getLibrary().then((state) => { if (mounted.current) setLibrary(state); }).catch(() => {});
  }, [resumeTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action: () => Promise<void>) => {
    if (!api || operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    changed.current = true;
    try { await action(); }
    catch { if (mounted.current) setError('Could not update your Steam connection. Please try again.'); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  };
  const start = () => run(async () => {
    const next = await api!.startLink(mode === 'desktop');
    if (!mounted.current) { void api!.cancelLink(next.id).catch(() => {}); return; }
    setQr(null);
    activeAttempt.current = next.id;
    setAttempt({ ...next, status: 'pending' });
  });
  const cancel = () => run(async () => {
    const id = activeAttempt.current;
    if (id) await api!.cancelLink(id);
    if (mounted.current) { activeAttempt.current = null; setAttempt(null); }
  });
  const confirm = () => run(async () => {
    if (attempt?.status !== 'verified' || !attempt.steamId) return;
    const next = await api!.confirmLink(attempt.id, !!library?.connection);
    if (mounted.current) { activeAttempt.current = null; setAttempt(null); setLibrary(next); }
  });
  const retryCheck = () => run(async () => {
    const next = await api!.getLibrary();
    if (mounted.current) setLibrary(next);
  });
  const refresh = () => run(async () => {
    const next = await api!.refresh();
    if (mounted.current) setLibrary(next);
  });
  const disconnect = () => run(async () => {
    await api!.disconnect();
    if (mounted.current) { setLibrary({ configured: library?.configured ?? false, connection: null, games: [], source: 'live' }); setAttempt(null); activeAttempt.current = null; }
  });
  // The handlers touch refs only when pressed, never during render.
  // eslint-disable-next-line react-hooks/refs
  const props = steamRowProps({ hasApi: !!api, library, attempt, mode, error, syncEnabled }, { start, cancel, confirm, retry: retryCheck, refresh, disconnect });
  const target = storeFocusTarget(FOCUS_KEY, !!props.primary, props.actions.length > 0);
  useEffect(() => {
    if (!changed.current) return;
    const timer = setTimeout(() => setFocus(target), 0);
    return () => clearTimeout(timer);
  }, [attempt?.status, library, syncEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  return <StoreRow store="steam" label="Steam" focusKey={FOCUS_KEY} busy={busy} autoFocusPrimary={autoFocusPrimary} {...props}>
    {attempt?.status === 'pending' && qr && <img src={qr} alt="QR code to connect Steam" width={320} height={320} />}
    {busy && <p role="status" className="text-[0.82em] text-muted">Updating Steam connection…</p>}
  </StoreRow>;
}
