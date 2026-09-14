import { AccountSyncToggle } from './AccountSyncToggle';
import { useEffect, useRef, useState } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { GogLibraryState, GogLinkState } from '@shared/gog';

function Button({ id, children, onPress }: { id: string; children: string; onPress(): void }) {
  const { ref, focused } = useFocusable({ focusKey: id, onEnterPress: onPress });
  return (
    <button
      ref={ref}
      data-focusable="true"
      onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide text-fg hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}
    >
      {children}
    </button>
  );
}
export function GogAccount() {
  const [syncEnabled, setSyncEnabled] = useState(false);
  const api = window.loadkit?.gog;
  const [library, setLibrary] = useState<GogLibraryState | null>(null);
  const [removing, setRemoving] = useState(false);
  const [candidate, setCandidate] = useState<GogLinkState | null>(null);
  const [busy, setBusy] = useState<'connect' | 'update' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const live = useRef(true);
  const running = useRef(false);
  const signingIn = useRef(false);
  const changed = useRef(false);
  useEffect(() => {
    live.current = true;
    const current = ++sequence.current;
    api
      ?.getLibrary()
      .then((state) => {
        if (live.current && current === sequence.current) setLibrary(state);
      })
      .catch(() => {
        if (live.current && current === sequence.current)
          setError('Could not check your GOG connection. Try again.');
      });
    return () => {
      live.current = false;
      if (signingIn.current) void api?.cancel().catch(() => {});
    };
  }, [api]);
  useEffect(() => {
    if (!changed.current) return;
    const timer = setTimeout(
      () =>
        setFocus(
          removing
            ? 'gog-remove-confirm'
            : candidate
              ? 'gog-confirm'
              : busy === 'connect'
                ? 'gog-cancel'
                : library?.connection
                  ? syncEnabled ? 'gog-refresh' : 'gog-sync'
                  : library?.available
                    ? 'gog-connect'
                    : 'gog-retry',
        ),
      0,
    );
    return () => clearTimeout(timer);
  }, [candidate, busy, library, removing, syncEnabled]);
  const run = async (kind: 'connect' | 'update', action: (current: number) => Promise<void>) => {
    if (!api || running.current) return;
    running.current = true;
    changed.current = true;
    const current = ++sequence.current;
    setBusy(kind);
    setError(null);
    try {
      await action(current);
    } catch {
      if (live.current && sequence.current === current)
        setError(
          kind === 'connect'
            ? 'GOG sign-in did not finish. Try again and complete sign-in in the GOG window.'
            : 'Could not update your GOG connection. Check your connection and system keychain, then retry.',
        );
    } finally {
      if (live.current && sequence.current === current) {
        running.current = false;
        setBusy(null);
      }
    }
  };
  const current = (n: number) => live.current && sequence.current === n;
  const connect = () =>
    run('connect', async (n) => {
      signingIn.current = true;
      const next = await api!.connect();
      if (current(n)) setCandidate(next);
    });
  const cancel = async () => {
    if (!api) return;
    const n = ++sequence.current;
    try {
      await api.cancel();
      if (current(n)) {
        setCandidate(null);
        setBusy(null);
        setError(null);
        running.current = false;
        signingIn.current = false;
      }
    } catch {
      if (current(n)) {
        setBusy(null);
        running.current = false;
        setError('Could not cancel GOG sign-in. Close the GOG window and try again.');
      }
    }
  };
  const confirm = () =>
    run('update', async (n) => {
      if (!candidate) return;
      try {
        const next = await api!.confirm(candidate.id, !!library?.connection);
        if (current(n)) setLibrary(next);
      } catch (error) {
        const next = await api!.getLibrary();
        if (current(n)) setLibrary(next);
        throw error;
      } finally {
        if (current(n)) {
          setCandidate(null);
          signingIn.current = false;
        }
      }
    });
  const refresh = () =>
    run('update', async (n) => {
      const next = await api!.refresh();
      if (current(n)) setLibrary(next);
    });
  const disconnect = () =>
    run('update', async (n) => {
      await api!.disconnect();
      const next = await api!.getLibrary();
      if (current(n)) setLibrary(next);
    });
  const save = () =>
    run('update', async (n) => {
      const next = await api!.save();
      if (current(n)) setLibrary(next);
    });
  const disconnectEverywhere = () =>
    run('update', async (n) => {
      await api!.disconnectEverywhere();
      const next = await api!.getLibrary();
      if (current(n)) {
        setLibrary(next);
        setRemoving(false);
      }
    });
  const retry = () =>
    run('update', async (n) => {
      const next = await api!.getLibrary();
      if (current(n)) setLibrary(next);
    });
  if (!api) return null;
  return (
    <section
      aria-label="GOG connection"
      aria-busy={!!busy}
      className="w-full min-w-0 break-words rounded-tile border border-line bg-surface/80 p-5"
    >
      <h2 className="font-display text-[1.1em] font-semibold text-fg">GOG</h2>
      <p className="mt-1 text-[0.85em] text-muted">
        Connect GOG to bring your owned games into Loadkit.
      </p>
      <AccountSyncToggle store="gog" onChange={setSyncEnabled} onResume={async () => { const current = ++sequence.current; const state = await api.getLibrary(); if (live.current && current === sequence.current) setLibrary(state); }} />
      {!library && !error && <p className="mt-3 text-muted">Checking GOG connection…</p>}
      {library && !library.available && (
        <p className="mt-3 text-muted">
          Your system keychain is unavailable. Unlock or set up secure storage, then retry.
        </p>
      )}
      {library?.connection && (
        <div className="mt-3 text-[0.85em] text-muted">
          <p>
            Connected GOG account: {library.connection.username}
          </p>
          <p>
            {library.games.length} owned games ·{' '}
            {library.source === 'cloud' ? 'Last account sync' : 'Last successful refresh'}:{' '}
            {library.connection.lastSyncedAt
              ? new Date(library.connection.lastSyncedAt).toLocaleString()
              : 'Never'}
          </p>
        </div>
      )}
      {library?.accountSync === 'saved' && (
        <p className="mt-2 text-muted">
          Saved to your Loadkit account.{' '}
          {library.authorizedOnDevice
            ? 'This device can refresh directly from GOG.'
            : 'Authorize GOG on this device to check for new purchases here.'}
        </p>
      )}
      {library?.accountSync === 'offline' && (
        <p role="status" className="mt-2 text-muted">
          Account sync is unavailable. Any saved games are kept. Retry when you are online.
        </p>
      )}
      {library?.accountSync === 'local' && library.connection && (
        <p className="mt-2 text-muted">
          This connection is only on this device. Save it to your Loadkit account to share your
          library.
        </p>
      )}
      {library?.connection && library.source === 'cache' && (
        <p className="mt-2 text-muted">
          Showing a saved library. Refresh to check your current ownership.
        </p>
      )}
      {library?.connection?.status === 'error' && (
        <p role="status" className="mt-2 text-muted">
          Could not refresh your GOG library. Your last successful library is kept.
        </p>
      )}
      {library?.connection?.status === 'expired' && (
        <p role="status" className="mt-2 text-muted">
          Your GOG sign-in expired. Connect GOG again to refresh your games.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-muted">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="mt-3 text-muted">
          {busy === 'connect'
            ? 'Finish signing in in the GOG window, then confirm your account here.'
            : 'Updating your GOG connection…'}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {removing ? (
          <>
            <p className="w-full text-fg">
              Remove GOG and its saved library from your Loadkit account? Other devices will lose
              Loadkit access to this connection when they next sync. Installed games stay on your
              devices.
            </p>
            <Button key="gog-remove-confirm" id="gog-remove-confirm" onPress={disconnectEverywhere}>
              Disconnect GOG everywhere
            </Button>
            <Button
              key="gog-remove-cancel"
              id="gog-remove-cancel"
              onPress={() => setRemoving(false)}
            >
              Keep GOG connected
            </Button>
          </>
        ) : candidate ? (
          <>
            <p className="w-full text-fg">
              {candidate.username} ({candidate.userId}) ·{' '}
              {library?.connection?.userId === candidate.userId
                ? 'Authorize GOG on this device?'
                : library?.connection
                  ? 'Replace your connected GOG account?'
                  : 'Is this your GOG account?'}
            </p>
            <Button key="gog-confirm" id="gog-confirm" onPress={confirm}>
              {library?.connection?.userId === candidate.userId
                ? 'Authorize this device'
                : library?.connection
                  ? 'Replace GOG account'
                  : 'Confirm GOG account'}
            </Button>
            <Button key="gog-cancel" id="gog-cancel" onPress={() => void cancel()}>
              Cancel GOG sign-in
            </Button>
          </>
        ) : busy === 'connect' ? (
          <Button key="gog-cancel" id="gog-cancel" onPress={() => void cancel()}>
            Cancel GOG sign-in
          </Button>
        ) : library && (library.available || library.connection) ? (
          <>
            {library.available && (
              <Button key="gog-connect" id="gog-connect" onPress={connect}>
                {library.connection
                  ? library.authorizedOnDevice === false
                    ? 'Authorize GOG on this device'
                    : 'Change GOG account'
                  : 'Connect GOG'}
              </Button>
            )}
            {library.connection && (
              <>
                {syncEnabled && <Button key="gog-refresh" id="gog-refresh" onPress={refresh}>
                  Refresh GOG library
                </Button>}
                {library.authorizedOnDevice !== false && (
                  <Button key="gog-disconnect" id="gog-disconnect" onPress={disconnect}>
                    Remove access on this device
                  </Button>
                )}
                {syncEnabled && library.canSaveToAccount && (
                  <Button key="gog-save" id="gog-save" onPress={save}>
                    Save to Loadkit account
                  </Button>
                )}
                {library.accountSync !== 'local' && (
                  <Button
                    key="gog-remove"
                    id="gog-remove"
                    onPress={() => {
                      changed.current = true;
                      setRemoving(true);
                    }}
                  >
                    Disconnect GOG everywhere…
                  </Button>
                )}
              </>
            )}
          </>
        ) : (
          <Button key="gog-retry" id="gog-retry" onPress={retry}>
            Retry GOG connection check
          </Button>
        )}
      </div>
    </section>
  );
}
