import { atomWithStorage } from 'jotai/utils';

/** Whether looping motion art (webm behind the focused tile / detail hero) is allowed to play,
 *  persisted to localStorage. Default on — motion is the enhancement, not something a user has
 *  to opt into, but it's one of the gates MotionArt checks alongside reduced-motion and
 *  battery. See components/MotionArt.tsx. */
export const motionEnabledAtom = atomWithStorage<boolean>('loadkit:motion-enabled', true);
