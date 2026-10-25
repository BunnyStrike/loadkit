import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { markHomeGamesStale } from '../../lib/useHomeGames';
import { FocusButton } from '../FocusButton';

/** What the person is asked before a mod leaves their library. Leaving the library never uninstalls anything. */
export const removeFromLibraryQuestion = (title: string, installedHere: boolean): string =>
  installedHere ? `Remove ${title} from your library? It stays installed on this device.` : `Remove ${title} from your library?`;

/**
 * "Add to library" / "In library ✓" for one mod. Adding is one press. The checked state is a button too: it takes the mod out of the
 * library after a small question (Cancel focused first), so a stray press never loses anything. Both states keep the same focus key,
 * so the controller stays on the button across the change. `onChanged` runs after the library was changed, for the page to read it again.
 * Put it in a wrapping flex row: the question takes its own full-width line.
 */
export function LibraryButton({ modId, title, inLibrary, installedHere, focusKey, onChanged }: {
  modId: string;
  title: string;
  inLibrary: boolean;
  installedHere: boolean;
  focusKey: string;
  onChanged(): void | Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const cancelKey = `${focusKey}::cancel`;
  const change = async (add: boolean) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await (add ? window.loadkit.mods.addToLibrary(modId) : window.loadkit.mods.removeFromLibrary(modId));
      markHomeGamesStale();
      await onChanged();
    } catch {
      if (live.current) setError("Couldn't change your library. Try again.");
    } finally {
      if (live.current) { setSaving(false); setAsking(false); }
    }
    // The question (and with it the focused button) is gone, or the label changed under the controller: it goes back to this button.
    setTimeout(() => setFocus(focusKey), 0);
  };
  return (
    <>
      <FocusButton focusKey={focusKey} variant="secondary" scrollOnFocus hoverFocus pressed={inLibrary} ariaDisabled={saving}
        onPress={() => {
          if (saving) return;
          if (!inLibrary) { void change(true); return; }
          setAsking(true);
          setTimeout(() => setFocus(cancelKey), 0); // taking something out is the choice that must be made on purpose
        }}>
        {inLibrary ? 'In library ✓' : 'Add to library'}
      </FocusButton>
      {asking && (
        <div role="group" aria-label="Remove from your library" className="basis-full rounded-sm2 border border-line p-3">
          <p>{removeFromLibraryQuestion(title, installedHere)}</p>
          <div className="mt-2 flex gap-2">
            <FocusButton focusKey={`${focusKey}::remove`} variant="danger" ariaDisabled={saving} onPress={() => void change(false)}>Remove from library</FocusButton>
            <FocusButton focusKey={cancelKey} variant="ghost" onPress={() => { setAsking(false); setTimeout(() => setFocus(focusKey), 0); }}>Cancel</FocusButton>
          </div>
        </div>
      )}
      {error && <p role="alert" className="basis-full text-[0.85em] text-danger">{error}</p>}
    </>
  );
}
