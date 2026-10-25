import { useCallback, useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useAtomValue, useStore } from 'jotai';
import { StatusChip } from '@novalite/rig-ui';
import type { ButtonVariant } from '@novalite/rig-ui';
import { STEAM_CHANGE_COPY } from '@shared/mods';
import type { ModOperation, ModPreview, ModSource, ModView } from '@shared/mods';
import { platformAtom } from '../input/inputMode';
import { NOT_INSTALLED_NOTICE, PLAY_REQUEST_LIFETIME_MS, pendingModPlayAtom } from '../lib/modPlay';
import { FocusButton } from './FocusButton';

/** A busy action stays focusable (aria-disabled) so the D-pad never loses its place mid-operation. */
function Action({
  id,
  children,
  onClick,
  disabled = false,
  variant = 'secondary',
}: {
  id: string;
  children: React.ReactNode;
  onClick(): void;
  disabled?: boolean;
  variant?: ButtonVariant;
}) {
  return (
    <FocusButton focusKey={id} variant={variant} scrollOnFocus hoverFocus ariaDisabled={disabled}
      onPress={() => { if (!disabled) onClick(); }}>
      {children}
    </FocusButton>
  );
}
export function ManagedModPanel({ gameKey }: { gameKey: string }) {
  const [views, setViews] = useState<ModView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [activity, setActivity] = useState('Working…'),
    [downloading, setDownloading] = useState(false),
    // The view whose "Set up Steam for me" is waiting on the person's go-ahead to restart Steam.
    [confirmSteam, setConfirmSteam] = useState<ModView | null>(null),
    // The view whose Steam tile is waiting on the same go-ahead.
    [confirmTile, setConfirmTile] = useState<ModView | null>(null),
    [notice, setNotice] = useState('');
  // A Steam tile for a mod only exists on SteamOS (Linux); elsewhere the button is not offered at all.
  const tilesOffered = useAtomValue(platformAtom).os === 'linux';
  // A Steam tile asked for a mod to be played: taken once the mods are loaded (see takeRequest below).
  const store = useStore();
  const [preview, setPreview] = useState<{ value: ModPreview; operation: ModOperation; id: string } | null>(
    null,
  );
  const working = useRef(false),
    live = useRef(true),
    token = useRef<string | null>(null),
    // What the latest load showed, and whether there was one: a play request is answered from these.
    shown = useRef<{ loaded: boolean; views: ModView[] }>({ loaded: false, views: [] }),
    onRequest = useRef<(request: { modId: string; at: number }, rows: ModView[]) => void>(() => {});
  /** Answers a pending request to play a mod, at most once: the atom is emptied before anything is done with it. */
  const takeRequest = useCallback(() => {
    const request = store.get(pendingModPlayAtom);
    if (!request || !shown.current.loaded) return;
    store.set(pendingModPlayAtom, null);
    onRequest.current(request, shown.current.views);
  }, [store]);
  const refresh = useCallback(async () => {
    const rows = await window.loadkit.mods.list(gameKey);
    // This panel is still They Hunger's own; the mods shelf and mod pages (Task 10) show the rest of the catalog.
    if (live.current) {
      const mine = rows.filter((row) => row.modId === 'they-hunger');
      shown.current = { loaded: true, views: mine };
      setViews(mine);
      takeRequest();
    }
  }, [gameKey, takeRequest]);
  // A request that arrives after the mods are already on screen.
  useEffect(() => store.sub(pendingModPlayAtom, takeRequest), [store, takeRequest]);
  useEffect(() => {
    live.current = true;
    void refresh().catch(() => {
      if (live.current) {
        setError('Mod information is unavailable. Choose your Steam folder or try again.');
        store.set(pendingModPlayAtom, null); // the error says what is wrong; there is nothing to play
      }
    });
    return () => {
      live.current = false;
      if (token.current) void window.loadkit.mods.cancel(token.current);
    };
  }, [refresh]);
  async function run(action: () => Promise<void>, label = 'Working…') {
    if (working.current) return;
    working.current = true;
    setActivity(label);
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : 'The mod operation could not finish.');
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  }
  /** Asks main to change Steam's settings. Main decides whether that needs a restart of Steam and, if so, answers
   *  `needsRestart` unless `allowRestart` was given: the question is asked only when main says so. */
  function setUpSteam(view: ModView, allowRestart: boolean) {
    return run(async () => {
      const result = await window.loadkit.mods.configureSteam(view.installationId, view.modId, allowRestart);
      if (result.needsRestart) {
        setConfirmSteam(view);
        // Cancel first: restarting Steam is the choice that must be made on purpose.
        setTimeout(() => setFocus('managed-mod-steam-cancel'), 0);
        return;
      }
      if (!result.ok) throw new Error(result.reason);
      if (result.restarting) {
        setNotice('Restarting Steam. Loadkit reopens when it is done.');
        return;
      }
      await refresh();
      // The button disappears once Steam is set up; keep D-pad focus in the panel.
      setTimeout(() => setFocus(`managed-mod-source-${view.installationId}`), 0);
    }, 'Setting up Steam…');
  }
  function closeSteamConfirm(view: ModView) {
    setConfirmSteam(null);
    setTimeout(() => setFocus(`managed-mod-configure-${view.installationId}`), 0);
  }
  /** Play, as the Play button and a Steam tile's request both do it: main re-checks everything before it starts the game. */
  function play(view: ModView) {
    return run(async () => {
      const result = await window.loadkit.mods.launch(view.installationId, view.modId);
      if (!result.ok) throw new Error(result.reason);
    });
  }
  /** Adds or removes the mod's Steam tile. Main answers `needsRestart` when Steam is running and the person has not agreed. */
  function changeTile(view: ModView, allowRestart: boolean) {
    const adding = !view.inSteam;
    return run(async () => {
      setNotice('');
      const options = { allowRestart };
      const result = adding
        ? await window.loadkit.mods.addToSteam(view.modId, options)
        : await window.loadkit.mods.removeFromSteam(view.modId, options);
      if ('needsRestart' in result) {
        setConfirmTile(view);
        // Cancel first: restarting Steam is the choice that must be made on purpose.
        setTimeout(() => setFocus('managed-mod-tile-cancel'), 0);
        return;
      }
      if (!result.ok) throw new Error(result.reason);
      if (result.restarting) {
        setNotice('Restarting Steam. Loadkit reopens when it is done.');
        return;
      }
      setNotice(adding ? `Added to Steam.${result.note ? ` ${result.note}` : ''}` : 'Removed from Steam.');
      await refresh();
      setTimeout(() => setFocus(`managed-mod-tile-${view.installationId}`), 0);
    }, adding ? 'Adding to Steam…' : 'Removing from Steam…');
  }
  function closeTileConfirm(view: ModView) {
    setConfirmTile(null);
    setTimeout(() => setFocus(`managed-mod-tile-${view.installationId}`), 0);
  }
  // A request to play a mod (from its Steam tile): Play goes through the Play button's own handler, and when Play is not allowed
  // the control that fixes that is where the controller lands.
  useEffect(() => {
    onRequest.current = (request, rows) => {
      if (Date.now() - request.at > PLAY_REQUEST_LIFETIME_MS) return;
      const view = rows.find((row) => row.modId === request.modId);
      const focusOn = (key: string) => setTimeout(() => setFocus(key), 0);
      if (!view) {
        setNotice(NOT_INSTALLED_NOTICE);
        focusOn('managed-mod-steam-folder');
        return;
      }
      const id = view.installationId;
      if (view.status === 'installed' && view.canLaunch) {
        void play(view);
        focusOn(`managed-mod-play-${id}`);
      } else if (view.status === 'installed' || view.status === 'recovery-needed') {
        focusOn(
          view.setup ? (view.setup.canConfigure ? `managed-mod-configure-${id}` : `managed-mod-recheck-${id}`)
            : view.canRecover ? `managed-mod-recover-${id}`
            : view.canImport ? `managed-mod-import-${id}`
            : `managed-mod-source-${id}`,
        );
      } else {
        setNotice(NOT_INSTALLED_NOTICE);
        focusOn(view.canDownload ? `managed-mod-download-${id}` : `managed-mod-source-${id}`);
      }
    };
  });
  async function prepare(view: ModView, operation: ModOperation, source?: ModSource) {
    await run(async () => {
      if (source === 'download') {
        setDownloading(true);
        setTimeout(() => setFocus('managed-mod-cancel-download'), 0);
      }
      const value = await window.loadkit.mods
        .prepare(view.installationId, view.modId, operation, source)
        .finally(() => {
          if (live.current) setDownloading(false);
        });
      if (!value) return;
      if ('ok' in value) {
        // The download wasn't the pinned file, or wasn't there: nothing was installed.
        setError(value.reason);
        return;
      }
      if (!live.current) {
        await window.loadkit.mods.cancel(value.token);
        return;
      }
      token.current = value.token;
      setPreview({ value, operation, id: view.installationId });
      setTimeout(() => setFocus(value.restartsSteam ? 'managed-mod-cancel' : 'managed-mod-confirm'), 0);
    }, source === 'download' ? 'Downloading They Hunger (47 MB) and checking it…' : 'Working…');
  }
  async function finish(commit: boolean) {
    if (!preview) return;
    await run(async () => {
      const p = preview;
      token.current = null;
      if (commit) {
        // Agreement is only what the person was shown: the sentence about Steam appears when main said the removal restarts it.
        const result = await window.loadkit.mods.commit(p.value.token, !!p.value.restartsSteam);
        if (result.needsRestart) {
          // Steam started since the preview was made. Nothing was removed; show the sentence and wait for another confirm.
          token.current = p.value.token;
          setPreview({ ...p, value: { ...p.value, restartsSteam: true } });
          setTimeout(() => setFocus('managed-mod-cancel'), 0); // agreeing to a restart is deliberate: Cancel first
          return;
        }
        setPreview(null);
        if (!result.ok) setError(result.reason ?? 'The change needs recovery.');
        else if (result.restarting) setNotice('Restarting Steam to finish this. Loadkit reopens when it is done.');
        else if (result.notice) setNotice(result.notice);
      } else {
        setPreview(null);
        await window.loadkit.mods.cancel(p.value.token);
      }
      await refresh();
      setTimeout(() => setFocus(`managed-mod-source-${p.id}`), 0);
    });
  }
  return (
    <section className="mt-5" aria-label="They Hunger mod">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Mods</h2>
      <div className="mt-2 rounded-sm2 border border-line p-3">
        <h3 className="font-display text-fg">They Hunger</h3>
        <p className="mt-1 text-[0.85em] text-muted">
          The Half-Life horror trilogy. Requires your own Half-Life. Loadkit downloads the mod from
          runthinkshootlive.com and checks it before installing.
        </p>
        {views.map((view) => (
          <div key={view.installationId} className="mt-3">
            {views.length > 1 && <p className="break-all text-[0.8em] text-muted">{view.location}</p>}
            {view.input === 'keyboard-mouse' && (
              <p className="mb-2 text-[0.85em] text-muted">
                Keyboard and mouse only: this 2006 mod doesn’t support a controller.
              </p>
            )}
            <p role="status" className="mb-2 flex flex-wrap items-center gap-2 text-[0.85em] text-muted">
              {view.status === 'installed' && <StatusChip tone="success">Installed</StatusChip>}
              {view.reason}
            </p>
            {view.canLaunch && view.tested && !view.tested.tested && (
              <p className="mb-2 text-[0.85em] text-muted">
                Not tested on your setup yet: {(view.tested.differs ?? []).join(', ')} differ from what we tested. It may still work.
              </p>
            )}
            {view.setup && (
              <div className="mb-3">
                <p className="text-[0.85em] text-fg">Set up Half-Life in Steam first:</p>
                <ol className="mt-1 space-y-1 text-[0.85em]">
                  {view.setup.steps.map((step) => (
                    <li key={step.id} className={step.done ? 'text-muted line-through' : 'text-fg'}>
                      <span aria-hidden="true">{step.done ? '✓ ' : '○ '}</span>
                      <span className="sr-only">{step.done ? 'Done: ' : 'To do: '}</span>
                      {step.label}
                    </li>
                  ))}
                </ol>
                {view.setup.steamRunning && !view.setup.canConfigure && (
                  <p className="mt-1 text-[0.8em] text-muted">Make these changes in Steam, then choose Check again.</p>
                )}
                {view.setup.note && <p className="mt-1 text-[0.8em] text-muted">{view.setup.note}</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {view.setup.canConfigure && (
                    <Action
                      id={`managed-mod-configure-${view.installationId}`}
                      variant="primary"
                      disabled={busy}
                      onClick={() => void setUpSteam(view, false)}
                    >
                      Set up Steam for me
                    </Action>
                  )}
                  <Action id={`managed-mod-recheck-${view.installationId}`} disabled={busy} onClick={() => void run(refresh)}>
                    Check again
                  </Action>
                </div>
                {confirmSteam?.installationId === view.installationId && (
                  <div role="group" aria-label="Restart Steam" className="mt-2 rounded-sm2 border border-line p-3">
                    <p>{STEAM_CHANGE_COPY.confirm}</p>
                    <div className="mt-2 flex gap-2">
                      <Action id="managed-mod-steam-restart" variant="primary" disabled={busy}
                        onClick={() => { closeSteamConfirm(view); void setUpSteam(view, true); }}>
                        Restart
                      </Action>
                      <Action id="managed-mod-steam-cancel" variant="ghost" disabled={busy} onClick={() => closeSteamConfirm(view)}>
                        Cancel
                      </Action>
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {view.canDownload && view.status !== 'installed' && (
                <Action
                  id={`managed-mod-download-${view.installationId}`}
                  variant="primary"
                  disabled={busy || !!preview}
                  onClick={() => void prepare(view, 'install', 'download')}
                >
                  Download and install
                </Action>
              )}
              <Action
                id={`managed-mod-source-${view.installationId}`}
                disabled={busy}
                onClick={() => void run(() => window.loadkit.mods.openSource(view.modId))}
              >
                Get mod archive
              </Action>
              {view.canImport && (
                <Action
                  id={`managed-mod-import-${view.installationId}`}
                  disabled={busy || !!preview}
                  onClick={() => void prepare(view, view.status === 'installed' ? 'update' : 'install')}
                >
                  {view.status === 'installed' ? 'Choose update archive' : 'Use a file I downloaded'}
                </Action>
              )}
              {view.canLaunch && (
                <Action
                  id={`managed-mod-play-${view.installationId}`}
                  variant="primary"
                  disabled={busy}
                  onClick={() => void play(view)}
                >
                  Play They Hunger
                </Action>
              )}
              {view.canRemove && (
                <Action
                  id={`managed-mod-remove-${view.installationId}`}
                  disabled={busy || !!preview}
                  onClick={() => void prepare(view, 'remove')}
                >
                  Remove mod
                </Action>
              )}
              {tilesOffered && view.status === 'installed' && (
                <Action
                  id={`managed-mod-tile-${view.installationId}`}
                  disabled={busy || !!preview}
                  onClick={() => void changeTile(view, false)}
                >
                  {view.inSteam ? 'Remove from Steam' : 'Add to Steam'}
                </Action>
              )}
              {view.canRecover && (
                <Action
                  id={`managed-mod-recover-${view.installationId}`}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await window.loadkit.mods.recover(view.installationId, view.modId);
                      if (!result.ok) throw new Error(result.reason);
                      await refresh();
                    })
                  }
                >
                  Restore interrupted change
                </Action>
              )}
            </div>
            {confirmTile?.installationId === view.installationId && (
              <div role="group" aria-label="Restart Steam to change the tile" className="mt-2 rounded-sm2 border border-line p-3">
                <p>{STEAM_CHANGE_COPY.confirm}</p>
                <div className="mt-2 flex gap-2">
                  <Action id="managed-mod-tile-restart" variant="primary" disabled={busy}
                    onClick={() => { closeTileConfirm(view); void changeTile(confirmTile, true); }}>
                    Restart
                  </Action>
                  <Action id="managed-mod-tile-cancel" variant="ghost" disabled={busy} onClick={() => closeTileConfirm(view)}>
                    Cancel
                  </Action>
                </div>
              </div>
            )}
          </div>
        ))}
        {!views.length && (
          <Action
            id="managed-mod-source"
            disabled={busy}
            onClick={() => void run(() => window.loadkit.mods.openSource('they-hunger'))}
          >
            Get mod archive
          </Action>
        )}
        {preview && (
          <div className="mt-3 rounded-sm2 border border-line p-3">
            <p>
              {preview.value.add} files added, {preview.value.replace} replaced, {preview.value.remove}{' '}
              removed.
            </p>
            <details>
              <summary>View affected files</summary>
              <ul className="max-h-48 overflow-auto text-[0.8em]">
                {preview.value.paths.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </details>
            <p className="my-2 text-[0.85em] text-muted">
              Your saves and files outside this mod stay in place. Changed mod files will stop this operation.
            </p>
            {preview.value.removesSteamTile && <p className="my-2 text-[0.85em] text-muted">Its Steam tile will be removed too.</p>}
            {preview.value.restartsSteam && <p className="my-2">{STEAM_CHANGE_COPY.confirm}</p>}
            <div className="flex gap-2">
              <Action id="managed-mod-confirm" variant={preview.operation === 'remove' ? 'danger' : 'primary'} disabled={busy} onClick={() => void finish(true)}>
                {preview.operation === 'remove' ? 'Confirm removal' : 'Confirm installation'}
              </Action>
              <Action id="managed-mod-cancel" variant="ghost" disabled={busy} onClick={() => void finish(false)}>
                Cancel
              </Action>
            </div>
          </div>
        )}
        <div className="mt-3">
          <Action
            id="managed-mod-steam-folder"
            disabled={busy || !!preview}
            onClick={() =>
              void run(async () => {
                if (await window.loadkit.mods.chooseSteamRoot()) await refresh();
              })
            }
          >
            Choose Steam folder
          </Action>
        </div>
        {busy && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="status" className="text-muted">
              {activity}
            </p>
            {downloading && (
              <Action id="managed-mod-cancel-download" variant="ghost" onClick={() => void window.loadkit.mods.cancelDownload()}>
                Cancel download
              </Action>
            )}
          </div>
        )}
        {notice && <p role="status" className="mt-2 text-[0.85em] text-muted">{notice}</p>}
        {error && (
          <p role="alert" className="mt-2 text-[0.85em] text-danger">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
