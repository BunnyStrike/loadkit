import { useCallback } from 'react';
import { useStore } from 'jotai';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { modalityAtom } from '../input/inputMode';

/** Keep the controller's return target under the pointer without moving browser focus.
 * useFocusScroll centers only for gamepad input, so hovering never moves the page.
 * Read the live store because mouse capture runs before React's hover handler.
 */
export function useHoverFocus(focusKey: string): () => void {
  const store = useStore();
  return useCallback(() => {
    if (store.get(modalityAtom) !== 'mouse') return;
    setFocus(focusKey);
  }, [focusKey, store]);
}
