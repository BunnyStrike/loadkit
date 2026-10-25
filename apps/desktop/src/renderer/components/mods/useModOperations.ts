import { useCallback, useEffect, useRef, useState } from 'react';
import { doesFocusableExist, getCurrentFocusKey, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { focusWhenReady } from '../../lib/focusWhenReady';
import { useAtomValue } from 'jotai';
import type { ModOperation, ModPreview, ModSource, ModView } from '@shared/mods';
import { platformAtom } from '../../input/inputMode';
import { formatBytes } from '../../lib/downloads';
import { markHomeGamesStale } from '../../lib/useHomeGames';

/** The named controls of a mod, as focus keys are made for them. */
export type ModControl =
  | 'play' | 'download' | 'repair' | 'source' | 'import' | 'remove' | 'tile' | 'recover' | 'configure' | 'recheck'
  | 'steam-cancel' | 'steam-restart' | 'tile-cancel' | 'tile-restart' | 'confirm' | 'cancel' | 'cancel-download' | 'steam-folder';

export interface ModOperationsOptions {
  /** Focus key of a control (`view` for the ones that belong to one installation). */
  key(control: ModControl, view?: ModView): string;
  /** Read the mods again; resolves with what is there now. */
  refresh(): Promise<ModView[]>;
  /** Where the controller goes when a change has finished and the control that was pressed may be gone: the primary action of the new state. */
  primary(views: ModView[]): string | undefined;
}

export interface ModPreviewState {
  value: ModPreview;
  operation: ModOperation;
  id: string;
  /** Why it was asked for, when that changes the words ("Confirm repair"). */
  purpose?: 'repair';
}

/**
 * What can be done to one mod on this device, with the questions that come first: install, update, repair and remove (each shows what
 * will change and waits for a confirm), Play, the Steam tile, and the Steam settings a route needs. One instance serves one mod, on a
 * mod's page or in its row on the Mods tab. Every change is followed by a re-read, and focus is handed to the new primary action,
 * because the control that was pressed is usually gone by then.
 */
export function useModOperations({ key, refresh, primary }: ModOperationsOptions) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [activity, setActivity] = useState('Working…'),
    [downloading, setDownloading] = useState(false),
    // The view whose "Set up Steam for me" is waiting on the person's go-ahead to restart Steam.
    [confirmSteam, setConfirmSteam] = useState<ModView | null>(null),
    // The view whose Steam tile is waiting on the same go-ahead.
    [confirmTile, setConfirmTile] = useState<ModView | null>(null),
    [notice, setNotice] = useState(''),
    [preview, setPreview] = useState<ModPreviewState | null>(null);
  // A Steam tile for a mod only exists on SteamOS (Linux); elsewhere the button is not offered at all.
  const tilesOffered = useAtomValue(platformAtom).os === 'linux';
  const working = useRef(false),
    live = useRef(true),
    token = useRef<string | null>(null);
  const options = useRef({ key, refresh, primary });
  useEffect(() => { options.current = { key, refresh, primary }; });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (token.current) void window.loadkit.mods.cancel(token.current);
    };
  }, []);
  const focusOn = (focusKey: string | undefined) => { if (focusKey) setTimeout(() => setFocus(focusKey), 0); };
  /** After a change: read again, tell the rest of Loadkit, and put the controller on the new primary action unless it is already
   *  somewhere that still exists (a press that changed nothing must not move it). */
  const settle = useCallback(async (lostFocus: boolean) => {
    markHomeGamesStale();
    const views = await options.current.refresh();
    if (!live.current) return views;
    const target = options.current.primary(views);
    if (target) {
      focusWhenReady(target, () => {
        const current = getCurrentFocusKey();
        return live.current && (lostFocus || !current || !doesFocusableExist(current));
      });
    }
    return views;
  }, []);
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
        focusOn(key('steam-cancel', view));
        return;
      }
      if (!result.ok) throw new Error(result.reason);
      if (result.restarting) {
        setNotice('Restarting Steam. Loadkit reopens when it is done.');
        return;
      }
      // The button disappears once Steam is set up; keep D-pad focus on what the mod can do now.
      await settle(true);
    }, 'Setting up Steam…');
  }
  function closeSteamConfirm(view: ModView) {
    setConfirmSteam(null);
    focusOn(key('configure', view));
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
      const choice = { allowRestart };
      const result = adding
        ? await window.loadkit.mods.addToSteam(view.modId, choice)
        : await window.loadkit.mods.removeFromSteam(view.modId, choice);
      if ('needsRestart' in result) {
        setConfirmTile(view);
        focusOn(key('tile-cancel', view));
        return;
      }
      if (!result.ok) throw new Error(result.reason);
      if (result.restarting) {
        setNotice('Restarting Steam. Loadkit reopens when it is done.');
        return;
      }
      setNotice(adding ? `Added to Steam.${result.note ? ` ${result.note}` : ''}` : 'Removed from Steam.');
      await options.current.refresh();
      markHomeGamesStale();
      focusOn(key('tile', view));
    }, adding ? 'Adding to Steam…' : 'Removing from Steam…');
  }
  function closeTileConfirm(view: ModView) {
    setConfirmTile(null);
    focusOn(key('tile', view));
  }
  async function prepare(view: ModView, operation: ModOperation, source?: ModSource, purpose?: 'repair') {
    await run(async () => {
      if (source === 'download') {
        setDownloading(true);
        focusOn(key('cancel-download'));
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
        // The Cancel download button is going; the control that started this is still there.
        focusOn(key(operation === 'install' ? 'download' : 'remove', view));
        return;
      }
      if (!live.current) {
        await window.loadkit.mods.cancel(value.token);
        return;
      }
      token.current = value.token;
      setPreview({ value, operation, id: view.installationId, ...(purpose ? { purpose } : {}) });
      focusOn(key(value.restartsSteam ? 'cancel' : 'confirm'));
    }, source === 'download'
      ? `Downloading ${view.title}${view.about ? ` (${formatBytes(view.about.sizeBytes)})` : ''} and checking it…`
      : 'Working…');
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
          focusOn(key('cancel')); // agreeing to a restart is deliberate: Cancel first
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
      // The Confirm and Cancel buttons are gone and so, usually, is Install or Remove: the new primary action takes the controller.
      await settle(true);
    });
  }
  return {
    error, setError, busy, activity, downloading, notice, setNotice, preview, confirmSteam, confirmTile, tilesOffered,
    run, settle, setUpSteam, closeSteamConfirm, play, changeTile, closeTileConfirm, prepare, finish,
  };
}
export type ModOperations = ReturnType<typeof useModOperations>;
