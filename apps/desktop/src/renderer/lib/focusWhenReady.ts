import { doesFocusableExist, setFocus } from '@noriginmedia/norigin-spatial-navigation';

const TRY_EVERY_MS = 40;
const GIVE_UP_AFTER = 10;

/**
 * Put the controller on `key` once a control with that key exists, trying for about half a second. A change has just been read back and
 * the screen is redrawing, so the control the person should land on may not be there yet; and it may never be (its row went away), in
 * which case nothing is focused rather than a key nothing owns. Returns a function that stops trying.
 */
export function focusWhenReady(key: string, shouldMove: () => boolean = () => true): () => void {
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    if (!shouldMove()) return;
    if (doesFocusableExist(key)) { setFocus(key); return; }
    if (++tries < GIVE_UP_AFTER) timer = setTimeout(attempt, TRY_EVERY_MS);
  };
  timer = setTimeout(attempt, 0);
  return () => clearTimeout(timer);
}
