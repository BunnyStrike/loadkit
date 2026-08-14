import { atom } from 'jotai';
import type { Presentation } from '@shared/types';

/** Manual presentation override — windowed-desktop vs. fullscreen-big-picture. Seeded at boot
 *  from `loadkit.getPresentation()` (App.tsx, mirroring platformAtom's getPlatformInfo seed) so
 *  Settings shows what is actually persisted on disk rather than always starting at 'auto'.
 *
 *  A SEPARATE axis from `manualModeAtom` (density preset) in input/inputMode.ts — this controls
 *  whether the OS window itself is fullscreen, not how dense the UI renders inside it. */
export const presentationAtom = atom<Presentation>('auto');
