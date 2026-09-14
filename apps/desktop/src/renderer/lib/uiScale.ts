import type { DisplayMode } from '@shared/types';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const REF_H = 1080; // the reference height each mode's tokens are designed for

/** One multiplier applied to the app shell so the UI fills the panel.
 *  Couch UIs scale by HEIGHT. tv scales up to fill big panels (1.0..2.5);
 *  handheld is fixed (Deck tokens already sized); desktop scales only mildly. */
export function uiScale(_viewportW: number, viewportH: number, mode: DisplayMode): number {
  if (mode === 'handheld') return 1;
  const raw = viewportH / REF_H;
  if (mode === 'tv') return clamp(raw, 1.0, 2.5);
  return clamp(raw, 1.0, 1.2); // desktop: mild bump on very large monitors only
}
