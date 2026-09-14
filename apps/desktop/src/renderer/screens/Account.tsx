import { EpicAccount } from '../components/EpicAccount';
import { AccountSyncToggle } from '../components/AccountSyncToggle';
import { useEffect, useRef, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import QRCode from 'qrcode';
import type { SteamLibraryState, SteamLinkStart, SteamLinkStatus } from '@shared/steam';
import type { Session } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { GogAccount } from '../components/GogAccount';
import { Screen } from '../components/Screen';

function Btn({ id, label, variant = 'secondary', onPress, focusKey }: {
  id: string; label: string; variant?: 'primary' | 'secondary'; onPress: () => void; focusKey?: string;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return (
    <button ref={ref} data-focusable="true" data-testid={id} onClick={onPress}
      className={`focus-ring rounded-sm2 px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide
        transition-colors ${variant === 'primary' ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-fg hover:bg-surface-2'}
        ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

const SIGNOUT_FOCUS_KEY = 'account-signout';
const BACK_FOCUS_KEY = 'account-back';

export function Account({ session, onBack, onSignedOut, mode = 'desktop' }: {
  session: Session; onBack: () => void; onSignedOut: () => void; mode?: 'desktop' | 'big-picture';
}) {
  const [busy, setBusy] = useState(false);

  // Focus a registered, non-destructive leaf so controller navigation starts reliably.
  const { ref, focusKey } = useFocusable({
    focusKey: 'account-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(BACK_FOCUS_KEY); }, []);

  async function signOut() {
    if (!window.loadkit || busy) return;
    setBusy(true);
    await window.loadkit.signOut();
    setBusy(false);
    onSignedOut();
  }
  const initial = (session.name || session.email || '?').trim().charAt(0).toUpperCase();
  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="mx-auto w-full max-w-[90em] gap-6 px-shell pb-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Account</h1>
            <p className="mt-2 text-[0.85em] text-muted">Your profile and connected game stores.</p>
          </div>
          <Btn id="account-back" label="Back" onPress={onBack} focusKey={BACK_FOCUS_KEY} />
        </header>
        <div className="flex flex-wrap items-center gap-4 rounded-tile border border-line bg-surface/80 p-5">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-accent font-display text-[1.4em] font-semibold text-accent-ink">
            {initial}
          </div>
          <div className="flex min-w-0 flex-1 flex-col break-words">
            {session.name && <span className="font-display text-[1.05em] font-semibold text-fg">{session.name}</span>}
            <span className="text-[0.9em] text-muted">{session.email}</span>
          </div>
          <Btn id="account-signout" label="Sign out" onPress={signOut} focusKey={SIGNOUT_FOCUS_KEY} />
        </div>
        <div>
          <h2 className="font-display text-[1.2em] font-semibold">Game stores</h2>
          <p className="mt-1 max-w-[65ch] text-[0.85em] text-muted">Sync your libraries across Loadkit devices. GOG and Epic sign-in stays securely on each device.</p>
        </div>
        <div className="grid items-start gap-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22em), 1fr))' }}>
        <SteamAccount key={session.userId} mode={mode} />
        <GogAccount key={`gog-${session.userId}`} />
        <EpicAccount key={`epic-${session.userId}`} />
        </div>
      </Screen>
    </FocusProvider>
  );
}


type LinkAttempt = SteamLinkStart & { status: SteamLinkStatus['status']; steamId?: string };

function SteamAccount({ mode }: { mode: 'desktop' | 'big-picture' }) {
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [library, setLibrary] = useState<SteamLibraryState | null>(null);
  const [attempt, setAttempt] = useState<LinkAttempt | null>(null);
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

  useEffect(() => {
    if (!changed.current) return;
    setFocus(attempt?.status === 'verified' && attempt.steamId ? 'steam-confirm' : attempt ? 'steam-cancel' : connectionUnavailable && api ? 'steam-retry' : library?.connection ? syncEnabled ? 'steam-refresh' : 'steam-sync' : library?.configured ? 'steam-connect' : BACK_FOCUS_KEY);
  }, [attempt?.status, library]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setFocus('steam-retry');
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
  return <section aria-label="Steam connection" aria-busy={busy} className="w-full min-w-0 break-words rounded-tile border border-line bg-surface/80 p-5">
    <h2 className="font-display text-[1.1em] font-semibold text-fg">Steam</h2>
    <p className="mt-1 text-[0.85em] text-muted">Connect Steam to browse owned games and guides before installing. Steam game details must be public to import your library.</p>
    {connectionUnavailable ? <div className="mt-3 space-y-3">
      <p className="text-muted">Could not check your Steam connection. Check your connection or sign in again, then retry.</p>
      {api && !attempt && <Btn id="steam-retry" focusKey="steam-retry" label="Retry connection check" onPress={retryCheck} />}
    </div> : notConfigured ? <p className="mt-3 text-muted">Steam connections are not available yet.</p> : !library && !error ? <p className="mt-3 text-muted">Checking Steam connection…</p> : null}
    {library?.connection && <div className="mt-3 text-[0.85em] text-muted">
      <p>Connected Steam account: {library.connection.steamId}</p>
      <p>{library.games.length} owned games · Last successful refresh: {library.connection.lastSyncedAt ? new Date(library.connection.lastSyncedAt).toLocaleString() : 'Never'}</p>
    </div>}
    {library?.source === 'cache' && <p className="mt-2 text-muted">Showing a saved library. Ownership has not been checked again.</p>}
    {!connectionUnavailable && library?.connection?.status === 'unavailable' && <p className="mt-2 text-muted">Steam did not expose a current library. Check that your Steam game details are public, then retry. Your last successful library is kept.</p>}
    {!connectionUnavailable && library?.connection?.status === 'error' && <p className="mt-2 text-muted">Could not refresh the Steam library. Retry when the service is available. Your last successful library is kept.</p>}
    <AccountSyncToggle store="steam" onChange={setSyncEnabled} onResume={async () => { const state = await api!.getLibrary(); if (mounted.current) setLibrary(state); }} />
    {error && <p role="alert" className="mt-3 text-muted">{error}</p>}
    {busy && <p role="status" className="mt-2 text-muted">Updating Steam connection…</p>}
    {attempt ? <div className="mt-4 space-y-3">
      {attempt.status === 'pending' && <>
        <p className="text-muted">{mode === 'big-picture' ? 'Scan to sign in to Steam on your phone.' : 'Sign in to Steam in your browser, then return here to confirm the account.'}</p>
        {qr && <img src={qr} alt="QR code to connect Steam" width={320} height={320} />}
        <p className="text-[0.8em] text-muted">This link expires at {new Date(attempt.expiresAt).toLocaleTimeString()}.</p>
      </>}
      {attempt.status === 'verified' && attempt.steamId && <>
        <p className="text-fg">Verified Steam account: {attempt.steamId}</p>
        <p className="text-muted">{library?.connection ? `Replace Steam account ${library.connection.steamId} with this account?` : 'Confirm this is your Steam account to connect it to Loadkit.'}</p>
        <Btn id="steam-confirm" focusKey="steam-confirm" variant="primary" label={library?.connection ? 'Replace Steam account' : 'Confirm Steam account'} onPress={confirm} />
      </>}
      {(attempt.status === 'expired' || attempt.status === 'cancelled') && <p className="text-muted">This Steam sign-in link has {attempt.status}. Cancel to start again.</p>}
      <Btn id="steam-cancel" focusKey="steam-cancel" label="Cancel" onPress={cancel} />
    </div> : !connectionUnavailable && (library?.configured || library?.connection) && <div className="mt-4 flex flex-wrap gap-2">
      {library.configured && <Btn id="steam-connect" focusKey="steam-connect" label={library.connection ? 'Change Steam account' : 'Connect Steam'} onPress={start} />}
      {library.connection && <>
        {syncEnabled && <Btn id="steam-refresh" focusKey="steam-refresh" label="Refresh library" onPress={refresh} />}
        <Btn id="steam-disconnect" focusKey="steam-disconnect" label="Disconnect Steam" onPress={disconnect} />
      </>}
    </div>}
  </section>;
}
