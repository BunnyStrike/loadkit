import { atomWithStorage } from 'jotai/utils';

/**
 * A theme is a `data-theme` value (see styles/tokens.css) that re-skins the whole app
 * by swapping the color tokens. Adding a theme = one CSS block + one entry here.
 * `swatch` is only for the picker preview. `premium` is a future gate (not enforced yet).
 */
export interface ThemeDef {
  id: string;
  name: string;
  premium?: boolean;
  swatch: { bg: string; surface: string; accent: string };
}

export const THEMES: ThemeDef[] = [
  { id: 'lime', name: 'Midnight Lime', swatch: { bg: '#0b0d11', surface: '#1b1f28', accent: '#c6ff3a' } },
  { id: 'revealed', name: 'Revealed', swatch: { bg: '#0b0713', surface: '#201829', accent: '#cc4dff' } },
  { id: 'ember', name: 'Ember', swatch: { bg: '#100b08', surface: '#271c16', accent: '#ff9d3c' } },
  { id: 'cobalt', name: 'Cobalt', swatch: { bg: '#080c13', surface: '#16202f', accent: '#2dd4ff' } },
  { id: 'crate', name: 'Crate', premium: true, swatch: { bg: '#0d0a0b', surface: '#221a1c', accent: '#ff2e4d' } },
];

export const DEFAULT_THEME = 'lime';

/** Current theme id, persisted to localStorage. */
export const themeAtom = atomWithStorage<string>('loadkit:theme', DEFAULT_THEME);

/** Whether looping motion art (webm behind the focused tile / detail hero) is allowed to play,
 *  persisted to localStorage. Default on — motion is the enhancement, not something a user has
 *  to opt into, but it's one of the gates MotionArt checks alongside reduced-motion and
 *  battery. See components/MotionArt.tsx. */
export const motionEnabledAtom = atomWithStorage<boolean>('loadkit:motion-enabled', true);
