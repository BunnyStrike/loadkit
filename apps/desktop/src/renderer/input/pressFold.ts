import type { NavIntent } from '@shared/types';

export type PressPath = 'chromium' | 'evdev';

/** A repeat of the same intent from the same source this soon is the same press. */
const SAME_PATH_MS = 40;

/** How long the source that acted keeps an intent. Covers one repeat (120 ms on both sources) plus
 *  how far the two drifted apart on the Steam Machine (up to about 85 ms). */
const OTHER_PATH_MS = 200;

/**
 * Decides whether a press acts or folds into its twin from the other source.
 *
 * On Linux one physical press can arrive twice: from Chromium's Gamepad API and from the main
 * process's evdev reader. Each source times a held direction's repeats on its own clock. A fixed
 * 40 ms window folded the first press, but once the two clocks drifted further apart, both acted
 * and a held direction moved twice as fast (`feel.repeat` repeated every 74 ms instead of 120 on the
 * Steam Machine, 2026-11-10, with a real Steam Controller also on).
 *
 * So the source that acted owns the intent. The other one only acts once the owner has been quiet
 * for OTHER_PATH_MS. Two people pressing the same direction within that time get one move.
 */
export function createPressFolder() {
  const last = new Map<NavIntent, { at: number; path: PressPath }>();
  return (intent: NavIntent, path: PressPath, now: number): 'acted' | 'folded' => {
    const prev = last.get(intent);
    if (prev && now - prev.at < (prev.path === path ? SAME_PATH_MS : OTHER_PATH_MS)) return 'folded';
    last.set(intent, { at: now, path });
    return 'acted';
  };
}
