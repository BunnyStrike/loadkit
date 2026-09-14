import { AccountSyncToggle } from './AccountSyncToggle';
import { useEffect, useRef, useState } from 'react';
import {
  setFocus,
  useFocusable,
} from '@noriginmedia/norigin-spatial-navigation';
import type { EpicLibraryState, EpicLinkState } from '@shared/epic';

function Button({
  id,
  children,
  onPress,
}: {
  id: string;
  children: string;
  onPress(): void;
}) {
  const { ref, focused } = useFocusable({
    focusKey: id,
    onEnterPress: onPress,
  });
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
export function EpicAccount() {
  const [syncEnabled, setSyncEnabled] = useState(false);
  const api = window.loadkit?.epic;
  const [library, setLibrary] = useState<EpicLibraryState | null>(null);
  const [removing, setRemoving] = useState(false);
  const [candidate, setCandidate] = useState<EpicLinkState | null>(null);
  const [busy, setBusy] = useState<'connect' | 'update' | 'import' | null>(null);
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
          setError('Could not check your Epic connection. Try again.');
      });
    return () => {
      live.current = false;
      if (signingIn.current) void api?.cancel().catch(() => {});
    };
  }, [api]);
  useEffect(() => {
    if (library?.connection?.status !== 'never' || busy || !api) return;
    const n = sequence.current;
    const timer = setTimeout(() => {
      void api.getLibrary().then(state => {
        if (live.current && sequence.current === n) setLibrary(state);
      }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
  }, [api, library, busy]);
  useEffect(() => {
    if (!changed.current) return;
    const timer = setTimeout(
      () =>
        setFocus(
          removing
            ? 'epic-remove-confirm'
            : candidate
              ? 'epic-confirm'
              : busy === 'connect'
                ? 'epic-cancel'
                : library?.connection
                  ? syncEnabled
                    ? 'epic-refresh'
                    : 'epic-sync'
                  : library?.available
                    ? 'epic-connect'
                    : 'epic-retry',
        ),
      0,
    );
    return () => clearTimeout(timer);
  }, [candidate, busy, library, removing, syncEnabled]);
  const run = async (
    kind: 'connect' | 'update' | 'import',
    action: (current: number) => Promise<void>,
  ) => {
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
            ? 'Epic sign-in did not finish. Try again and complete sign-in in the Epic window.'
            : 'Could not update your Epic connection. Check your connection and system keychain, then retry.',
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
        setError(
          'Could not cancel Epic sign-in. Close the Epic window and try again.',
        );
      }
    }
  };
  const confirm = () =>
    run('import', async (n) => {
      if (!candidate) return;
      const confirming = candidate;
      signingIn.current = false;
      setCandidate(null);
      try {
        const next = await api!.confirm(confirming.id, !!library?.connection);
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
      aria-label="Epic connection"
      aria-busy={!!busy}
      className="w-full min-w-0 break-words rounded-tile border border-line bg-surface/80 p-5"
    >
      <h2 className="font-display text-[1.1em] font-semibold text-fg">Epic</h2>
      <p className="mt-1 text-[0.85em] text-muted">
        Connect with your Epic email sign-in to bring your owned games into Loadkit.
      </p>
      <AccountSyncToggle
        store="epic"
        onChange={setSyncEnabled}
        onResume={async () => {
          if (running.current) return;
          const current = ++sequence.current;
          const state = await api.getLibrary();
          if (live.current && current === sequence.current) setLibrary(state);
        }}
      />
      {!library && !error && (
        <p className="mt-3 text-muted">Checking Epic connection…</p>
      )}
      {library && !library.available && (
        <p className="mt-3 text-muted">
          Your system keychain is unavailable. Unlock or set up secure storage,
          then retry.
        </p>
      )}
      {library?.connection && (
        <div className="mt-3 text-[0.85em] text-muted">
          <p>
            Connected Epic account: {library.connection.username}
          </p>
          <p>
            {library.games.length} owned games ·{' '}
            {library.source === 'cloud'
              ? 'Last account sync'
              : 'Last successful refresh'}
            :{' '}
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
            ? 'This device can refresh directly from Epic.'
            : 'Authorize Epic on this device to check for new purchases here.'}
        </p>
      )}
      {library?.accountSync === 'offline' && (
        <p role="status" className="mt-2 text-muted">
          Account sync is unavailable. Any saved games are kept. Retry when you
          are online.
        </p>
      )}
      {library?.accountSync === 'local' && library.connection && (
        <p className="mt-2 text-muted">
          This connection is only on this device. Save it to your Loadkit
          account to share your library.
        </p>
      )}
      {library?.connection?.lastSyncedAt && library.source === 'cache' && (
        <p className="mt-2 text-muted">
          Showing a saved library. Refresh to check your current ownership.
        </p>
      )}
      {library?.connection?.status === 'never' && !busy && (
        <p role="status" className="mt-2 text-muted">Your first Epic library import has not finished. If it was interrupted, select Refresh Epic library to retry.</p>
      )}
      {library?.connection?.status === 'error' && (
        <p role="status" className="mt-2 text-muted">
          Could not refresh your Epic library. Your last successful library is
          kept.
        </p>
      )}
      {library?.connection?.status === 'expired' && (
        <p role="status" className="mt-2 text-muted">
          Your Epic sign-in expired. Connect Epic again to refresh your games.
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
            ? 'Finish signing in in the Epic window, then confirm your account here.'
            : busy === 'import'
              ? 'Importing your Epic library. Large libraries can take a little while. You can leave this page and the import will continue.'
              : 'Updating your Epic connection…'}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {removing ? (
          <>
            <p className="w-full text-fg">
              Remove Epic and its saved library from your Loadkit account? Other
              devices will lose Loadkit access to this connection when they next
              sync. Installed games stay on your devices.
            </p>
            <Button
              key="epic-remove-confirm"
              id="epic-remove-confirm"
              onPress={disconnectEverywhere}
            >
              Disconnect Epic everywhere
            </Button>
            <Button
              key="epic-remove-cancel"
              id="epic-remove-cancel"
              onPress={() => setRemoving(false)}
            >
              Keep Epic connected
            </Button>
          </>
        ) : candidate ? (
          <>
            <p className="w-full text-fg">
              {candidate.username} ·{' '}
              {library?.connection?.userId === candidate.userId
                ? 'Authorize Epic on this device?'
                : library?.connection
                  ? 'Replace your connected Epic account?'
                  : 'Is this your Epic account?'}
            </p>
            <Button key="epic-confirm" id="epic-confirm" onPress={confirm}>
              {library?.connection?.userId === candidate.userId
                ? 'Authorize this device'
                : library?.connection
                  ? 'Replace Epic account'
                  : 'Confirm Epic account'}
            </Button>
            <Button
              key="epic-cancel"
              id="epic-cancel"
              onPress={() => void cancel()}
            >
              Cancel Epic sign-in
            </Button>
          </>
        ) : busy === 'connect' ? (
          <Button
            key="epic-cancel"
            id="epic-cancel"
            onPress={() => void cancel()}
          >
            Cancel Epic sign-in
          </Button>
        ) : library && (library.available || library.connection) ? (
          <>
            {library.available && (
              <Button key="epic-connect" id="epic-connect" onPress={connect}>
                {library.connection
                  ? library.authorizedOnDevice === false
                    ? 'Authorize Epic on this device'
                    : 'Change Epic account'
                  : 'Connect Epic'}
              </Button>
            )}
            {library.connection && (
              <>
                {syncEnabled && (
                  <Button
                    key="epic-refresh"
                    id="epic-refresh"
                    onPress={refresh}
                  >
                    Refresh Epic library
                  </Button>
                )}
                {library.authorizedOnDevice !== false && (
                  <Button
                    key="epic-disconnect"
                    id="epic-disconnect"
                    onPress={disconnect}
                  >
                    Remove access on this device
                  </Button>
                )}
                {syncEnabled && library.canSaveToAccount && (
                  <Button key="epic-save" id="epic-save" onPress={save}>
                    Save to Loadkit account
                  </Button>
                )}
                {library.accountSync !== 'local' && (
                  <Button
                    key="epic-remove"
                    id="epic-remove"
                    onPress={() => {
                      changed.current = true;
                      setRemoving(true);
                    }}
                  >
                    Disconnect Epic everywhere…
                  </Button>
                )}
              </>
            )}
          </>
        ) : (
          <Button key="epic-retry" id="epic-retry" onPress={retry}>
            Retry Epic connection check
          </Button>
        )}
      </div>
    </section>
  );
}
