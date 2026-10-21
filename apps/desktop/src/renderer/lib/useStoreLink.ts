import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { StatusTone } from '@novalite/rig-ui';
import type { GogAccountApi, GogLibraryState, GogLinkState } from '@shared/gog';
import type { StoreAction, StoreButton } from '../components/StoreRow';
import { storeFocusTarget } from '../components/StoreRow';

/** GOG and Epic share one credential-free account API and library shape (shared/epic aliases GOG's). */
export type GogLikeApi = GogAccountApi;
type Kind = 'connect' | 'update' | 'import';
type Chip = { tone: StatusTone; label: string };

export function linkChip(library: GogLibraryState | null, failed: boolean, signingIn = false, importing = false): Chip {
  if (signingIn) return { tone: 'info', label: 'Signing in' };
  if (!library) return failed ? { tone: 'danger', label: 'Problem' } : { tone: 'neutral', label: 'Checking' };
  const c = library.connection;
  if (!c) return library.available ? { tone: 'neutral', label: 'Not connected' } : { tone: 'danger', label: 'Problem' };
  if (importing || c.status === 'never') return { tone: 'info', label: 'Importing' };
  if (c.status === 'expired') return { tone: 'warn', label: 'Sign in again' };
  if (c.status === 'error') return { tone: 'danger', label: 'Problem' };
  return { tone: 'success', label: 'Connected' };
}

/** All of a GOG/Epic row's state and flows (sign-in, confirm, refresh, save, remove), as the props a StoreRow shows. */
export function useStoreLink(api: GogLikeApi | undefined, opts: {
  store: 'gog' | 'epic'; label: string; focusKey: string; syncEnabled: boolean; resumeTick?: number;
}) {
  const { store, label, focusKey, syncEnabled, resumeTick = 0 } = opts;
  const [library, setLibrary] = useState<GogLibraryState | null>(null);
  const [removing, setRemoving] = useState(false);
  const [candidate, setCandidate] = useState<GogLinkState | null>(null);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const live = useRef(true);
  const running = useRef(false);
  const signingIn = useRef(false);
  const changed = useRef(false);
  const current = (n: number) => live.current && sequence.current === n;

  useEffect(() => {
    live.current = true;
    const n = ++sequence.current;
    api?.getLibrary().then((state) => { if (current(n)) setLibrary(state); })
      .catch(() => { if (current(n)) setError(`Could not check your ${label} connection. Try again.`); });
    return () => {
      live.current = false;
      if (signingIn.current) void api?.cancel().catch(() => {});
    };
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  // Epic's first import can finish in the background: look again every 2 s while it says "never".
  useEffect(() => {
    if (store !== 'epic' || library?.connection?.status !== 'never' || busy || !api) return;
    const n = sequence.current;
    const timer = setTimeout(() => {
      void api.getLibrary().then((state) => { if (current(n)) setLibrary(state); }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
  }, [api, library, busy, store]); // eslint-disable-line react-hooks/exhaustive-deps

  // Turning sync back on re-reads the library.
  useEffect(() => {
    if (!resumeTick || !api || running.current) return;
    const n = ++sequence.current;
    void api.getLibrary().then((state) => { if (current(n)) setLibrary(state); }).catch(() => {});
  }, [resumeTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (kind: Kind, action: (n: number) => Promise<void>) => {
    if (!api || running.current) return;
    running.current = true;
    changed.current = true;
    const n = ++sequence.current;
    setBusy(kind);
    setError(null);
    try { await action(n); }
    catch {
      if (current(n)) setError(kind === 'connect'
        ? `${label} sign-in did not finish. Try again and complete sign-in in the ${label} window.`
        : `Could not update your ${label} connection. Check your connection and system keychain, then retry.`);
    } finally {
      if (current(n)) { running.current = false; setBusy(null); }
    }
  };
  const connect = () => run('connect', async (n) => {
    signingIn.current = true;
    const next = await api!.connect();
    if (current(n)) setCandidate(next);
  });
  const cancel = async () => {
    if (!api) return;
    changed.current = true;
    const n = ++sequence.current;
    try {
      await api.cancel();
      if (current(n)) { setCandidate(null); setBusy(null); setError(null); running.current = false; signingIn.current = false; }
    } catch {
      if (current(n)) { setBusy(null); running.current = false; setError(`Could not cancel ${label} sign-in. Close the ${label} window and try again.`); }
    }
  };
  const confirm = () => run(store === 'epic' ? 'import' : 'update', async (n) => {
    if (!candidate) return;
    const confirming = candidate;
    signingIn.current = false;
    setCandidate(null);
    try {
      const next = await api!.confirm(confirming.id, !!library?.connection);
      if (current(n)) setLibrary(next);
    } catch (e) {
      const next = await api!.getLibrary();
      if (current(n)) setLibrary(next);
      throw e;
    } finally {
      if (current(n)) { setCandidate(null); signingIn.current = false; }
    }
  });
  const refresh = () => run('update', async (n) => { const next = await api!.refresh(); if (current(n)) setLibrary(next); });
  const reload = () => run('update', async (n) => { const next = await api!.getLibrary(); if (current(n)) setLibrary(next); });
  const disconnect = () => run('update', async (n) => {
    await api!.disconnect();
    const next = await api!.getLibrary();
    if (current(n)) setLibrary(next);
  });
  const save = () => run('update', async (n) => { const next = await api!.save(); if (current(n)) setLibrary(next); });
  const disconnectEverywhere = () => run('update', async (n) => {
    await api!.disconnectEverywhere();
    const next = await api!.getLibrary();
    if (current(n)) { setLibrary(next); setRemoving(false); }
  });
  const askRemove = () => { changed.current = true; setRemoving(true); };

  const conn = library?.connection ?? null;
  const connectLabel = !conn ? `Connect ${label}`
    : library!.authorizedOnDevice === false ? `Authorize ${label} on this device`
    : conn.status === 'expired' ? `Sign in to ${label} again` : null;

  // Handlers read refs only when pressed, never during render.
  /* eslint-disable react-hooks/refs */
  let primary: StoreButton | undefined;
  let alt: StoreButton | undefined;
  const actions: StoreAction[] = [];
  const refreshLabel = `Refresh ${label} library`;
  if (removing) {
    primary = { label: `Disconnect ${label} everywhere`, variant: 'danger', onPress: () => void disconnectEverywhere() };
    alt = { label: `Keep ${label} connected`, onPress: () => setRemoving(false) };
  } else if (candidate) {
    primary = { label: conn?.userId === candidate.userId ? 'Authorize this device' : conn ? `Replace ${label} account` : `Confirm ${label} account`, onPress: () => void confirm() };
    alt = { label: `Cancel ${label} sign-in`, onPress: () => void cancel() };
  } else if (busy === 'connect') {
    primary = { label: `Cancel ${label} sign-in`, variant: 'secondary', onPress: () => void cancel() };
  } else if (busy === 'import') {
    primary = { label: 'Importing…', variant: 'secondary', busy: true, onPress: () => {} };
  } else if (library && (library.available || conn)) {
    if (library.available && connectLabel) primary = { label: connectLabel, onPress: () => void connect() };
    else if (conn && syncEnabled) primary = { label: refreshLabel, onPress: () => void refresh() };
    if (conn) {
      if (library.available) actions.push({ id: 'change', label: `Change ${label} account`, onPress: () => void connect(), detail: `Sign in with a different ${label} account. You confirm before anything is replaced.` });
      if (syncEnabled && primary?.label !== refreshLabel) actions.push({ id: 'refresh', label: refreshLabel, onPress: () => void refresh(), detail: 'Check for new purchases now.' });
      if (library.authorizedOnDevice !== false) actions.push({ id: 'remove-device', label: 'Remove access on this device', danger: true, onPress: () => void disconnect(), detail: 'Signs this device out of the store. Your saved library stays on your Loadkit account.' });
      if (syncEnabled && library.canSaveToAccount) actions.push({ id: 'save', label: 'Save to Loadkit account', onPress: () => void save(), detail: 'Share this connection and library with your other devices.' });
      if (library.accountSync !== 'local') actions.push({ id: 'remove-everywhere', label: `Disconnect ${label} everywhere…`, danger: true, onPress: askRemove, detail: `Removes ${label} and its saved library from your Loadkit account. Other devices lose access when they next sync. Installed games stay on your devices.` });
    }
  } else if (error || (library && !library.available)) {
    primary = { label: `Retry ${label} connection check`, variant: 'secondary', onPress: () => void reload() };
  }

  /* eslint-enable react-hooks/refs */

  // Short line on the row; anything longer goes to `note` (shown under it) or `notes` (the sheet).
  let statusLine: string;
  let note: string | undefined;
  const notes: string[] = [];
  if (candidate) {
    const who = store === 'gog' ? `${candidate.username} (${candidate.userId})` : candidate.username;
    statusLine = `${who} · ${conn?.userId === candidate.userId ? `Authorize ${label} on this device?` : conn ? `Replace your connected ${label} account?` : `Is this your ${label} account?`}`;
  } else if (busy === 'connect') statusLine = `Finish signing in in the ${label} window, then confirm your account here.`;
  else if (busy === 'import') statusLine = `Importing your ${label} library. Large libraries can take a little while. You can leave this page and the import will continue.`;
  else if (busy === 'update') statusLine = `Updating your ${label} connection…`;
  else if (!library) statusLine = error ? `Could not check your ${label} connection.` : `Checking ${label} connection…`;
  else if (!conn) statusLine = library.available
    ? store === 'epic' ? 'Connect with your Epic email sign-in to bring your owned games into Loadkit.' : `Connect ${label} to bring your owned games into Loadkit.`
    : 'Your system keychain is unavailable. Unlock or set up secure storage, then retry.';
  else {
    const sync = library.accountSync === 'saved' ? ' · Saved to your Loadkit account' : library.accountSync === 'local' ? ' · Only on this device' : '';
    statusLine = `${conn.username} · ${library.games.length} owned games${sync}`;
  }
  if (library && conn && !busy) {
    notes.push(`${library.source === 'cloud' ? 'Last account sync' : 'Last successful refresh'}: ${conn.lastSyncedAt ? new Date(conn.lastSyncedAt).toLocaleString() : 'Never'}`);
    if (library.accountSync === 'saved') notes.push(library.authorizedOnDevice ? `This device can refresh directly from ${label}.` : `Authorize ${label} on this device to check for new purchases here.`);
    if (library.accountSync === 'local') notes.push(`This connection is only on this device. Save it to your Loadkit account to share your library.`);
    if (conn.lastSyncedAt && library.source === 'cache') notes.push('Showing a saved library. Refresh to check your current ownership.');
    if (!library.available) notes.push('Your system keychain is unavailable. Unlock or set up secure storage to sign in on this device.');
    if (!note) {
      if (library.accountSync === 'offline') note = 'Account sync is unavailable. Any saved games are kept. Retry when you are online.';
      else if (conn.status === 'error') note = `Could not refresh your ${label} library. Your last successful library is kept.`;
      else if (conn.status === 'expired') note = `Your ${label} sign-in expired. Connect ${label} again to refresh your games.`;
      else if (conn.status === 'never' && store === 'epic') note = 'Your first Epic library import has not finished. If it was interrupted, select Refresh Epic library to retry.';
    }
  }

  if (removing) note = `Remove ${label} and its saved library from your Loadkit account? Other devices will lose Loadkit access to this connection when they next sync. Installed games stay on your devices.`;

  const chip = linkChip(library, !!error, !!candidate || busy === 'connect', busy === 'import');
  // eslint-disable-next-line react-hooks/refs
  const target = storeFocusTarget(focusKey, !!primary, actions.length > 0);
  useEffect(() => {
    if (!changed.current) return;
    const timer = setTimeout(() => setFocus(target), 0);
    return () => clearTimeout(timer);
  }, [candidate, busy, library, removing, syncEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  return { state: library, chip, statusLine, note, alert: error ?? undefined, notes, primary, alt, actions, busy, error };
}
