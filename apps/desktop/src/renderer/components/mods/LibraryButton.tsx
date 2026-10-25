import { useLayoutEffect, useRef, useState } from 'react';
import { getCurrentFocusKey, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { focusWhenReady } from '../../lib/focusWhenReady';
import { markHomeGamesStale } from '../../lib/useHomeGames';
import { FocusButton } from '../FocusButton';

/** What the person is asked before a mod leaves their library. Leaving the library alone never uninstalls anything; when the mod can be
 *  uninstalled here, the question offers that as its own choice. */
export const removeFromLibraryQuestion = (title: string, installedHere: boolean, canUninstall = false): string =>
  !installedHere ? `Remove ${title} from your library?`
    : canUninstall ? `Remove ${title} from your library? You can keep it installed on this device, or uninstall it here too.`
      : `Remove ${title} from your library? It stays installed on this device.`;

/**
 * "Add to library" / "In library ✓" for one mod. Adding is one press. The checked state is a button too: it takes the mod out of the
 * library after a small question (Cancel focused first), so a stray press never loses anything. Both states keep the same focus key,
 * so the controller stays on the button across the change. `onChanged` runs after the library was changed, for the page to read it again.
 * When the mod is installed here and can be removed, `onUninstall` adds "Remove and uninstall here": the mod leaves the library, then
 * the usual removal question opens (the same one Remove asks, which keeps saves and says when Steam must restart).
 * Put it in a wrapping flex row: the question takes its own full-width line.
 */
export function LibraryButton({ modId, title, inLibrary, installedHere, focusKey, onChanged, onUninstall, uninstallBusy = false }: {
  modId: string;
  title: string;
  inLibrary: boolean;
  installedHere: boolean;
  focusKey: string;
  onChanged(): void | Promise<unknown>;
  /** Opens the mod's removal question (the existing remove path). Given only when it is installed here and can be removed. */
  onUninstall?: () => Promise<unknown>;
  /** Another change of this mod is in progress or waiting on its own question: uninstalling cannot start now. */
  uninstallBusy?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(true);
  // Hand-offs of the controller are timers; they die with the button, so a page that has already gone is never handed the controller.
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const focusLater = (key: string) => {
    const timer = setTimeout(() => { timers.current.delete(timer); if (live.current) setFocus(key); }, 0);
    timers.current.add(timer);
  };
  // A layout effect: its cleanup runs the moment the page is gone, before anything else the button had going on.
  useLayoutEffect(() => {
    live.current = true;
    const pending = timers.current;
    return () => { live.current = false; pending.forEach(clearTimeout); pending.clear(); };
  }, []);
  const cancelKey = `${focusKey}::cancel`;
  const canUninstall = installedHere && !!onUninstall;
  const change = async (add: boolean, uninstall = false) => {
    if (saving || (uninstall && uninstallBusy)) return;
    setSaving(true);
    setError('');
    let changed = false;
    try {
      await (add ? window.loadkit.mods.addToLibrary(modId) : window.loadkit.mods.removeFromLibrary(modId));
      changed = true;
      markHomeGamesStale();
      await onChanged();
    } catch (e) {
      console.warn(`[loadkit] could not change the mod library for ${modId}: ${e instanceof Error ? e.message : String(e)}`);
      if (live.current) setError("Couldn't change your library. Try again.");
    } finally {
      if (live.current) { setSaving(false); setAsking(false); }
    }
    if (uninstall && changed && onUninstall && live.current) {
      // The removal question takes the controller (Confirm, or Cancel when Steam must restart). If it did not open, the controller is
      // still on this question, which is gone: it comes back to this button.
      await onUninstall();
      if (live.current) focusWhenReady(focusKey, () => { const current = getCurrentFocusKey(); return live.current && (!current || current.startsWith(`${focusKey}::`)); });
      return;
    }
    // The question (and with it the focused button) is gone, or the label changed under the controller: it goes back to this button
    // (unless this button went with its page, which is what onChanged may have just done).
    focusLater(focusKey);
  };
  return (
    <>
      <FocusButton focusKey={focusKey} variant="secondary" scrollOnFocus hoverFocus pressed={inLibrary} ariaDisabled={saving}
        onPress={() => {
          if (saving) return;
          if (!inLibrary) { void change(true); return; }
          setAsking(true);
          focusLater(cancelKey); // taking something out is the choice that must be made on purpose
        }}>
        {inLibrary ? 'In library ✓' : 'Add to library'}
      </FocusButton>
      {asking && (
        <div role="group" aria-label="Remove from your library" className="basis-full rounded-sm2 border border-line p-3">
          <p>{removeFromLibraryQuestion(title, installedHere, canUninstall)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <FocusButton focusKey={`${focusKey}::remove`} variant="danger" ariaDisabled={saving} onPress={() => void change(false)}>Remove from library</FocusButton>
            {canUninstall && (
              <FocusButton focusKey={`${focusKey}::uninstall`} variant="danger" ariaDisabled={saving || uninstallBusy} onPress={() => void change(false, true)}>
                Remove and uninstall here
              </FocusButton>
            )}
            <FocusButton focusKey={cancelKey} variant="ghost" onPress={() => { setAsking(false); focusLater(focusKey); }}>Cancel</FocusButton>
          </div>
        </div>
      )}
      {error && <p role="alert" className="basis-full text-[0.85em] text-danger">{error}</p>}
    </>
  );
}
