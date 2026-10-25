import { useEffect, useRef, useState } from 'react';
import { MODS_UNAVAILABLE } from '../../lib/modCopy';
import { FocusButton } from '../FocusButton';

/**
 * What a device that runs mods shows when the mods could not be read (no Steam found, a broken folder): the plain sentence, and the two
 * things that can fix it, both real controls the D-pad reaches: pick the Steam folder, or try again. It sits outside any card that needs
 * the mods to have loaded, so it exists exactly when the alert does. `onRetry` reads the mods again and rejects if that fails.
 */
export function ModLoadFailure({ onRetry, folderKey, retryKey }: { onRetry(): Promise<unknown>; folderKey: string; retryKey: string }) {
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = async (action: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await action()) await onRetry();
    } catch {
      // Still failing: the sentence above stays, and so do these two buttons.
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <div className="mt-3">
      <p role="alert" className="text-[0.85em] text-danger">{MODS_UNAVAILABLE}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <FocusButton focusKey={folderKey} variant="secondary" scrollOnFocus hoverFocus ariaDisabled={busy}
          onPress={() => void run(() => window.loadkit.mods.chooseSteamRoot())}>
          Choose Steam folder
        </FocusButton>
        <FocusButton focusKey={retryKey} variant="secondary" scrollOnFocus hoverFocus ariaDisabled={busy}
          onPress={() => void run(async () => true)}>
          Try again
        </FocusButton>
      </div>
    </div>
  );
}
