import { useCallback, useRef } from 'react';

const PRESSES = 7;
const MAX_GAP_MS = 2000;

/** Counts quick presses on a hidden target. The 7th press, each within 2 s of the previous one,
 *  calls `onUnlock` once and resets; a slower press starts the count over from that press. */
export function useDeveloperUnlock(onUnlock: () => void, now: () => number = Date.now): { press(): void } {
  const state = useRef({ count: 0, last: 0 });
  const press = useCallback(() => {
    const t = now();
    const s = state.current;
    s.count = s.count > 0 && t - s.last <= MAX_GAP_MS ? s.count + 1 : 1;
    s.last = t;
    if (s.count >= PRESSES) {
      s.count = 0;
      onUnlock();
    }
  }, [onUnlock, now]);
  return { press };
}
