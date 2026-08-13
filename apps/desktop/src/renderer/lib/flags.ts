import { atom, useAtomValue, type createStore } from 'jotai';
import type { FlagMap } from '@shared/flags';

type JotaiStore = ReturnType<typeof createStore>;

/** Resolved flags for this session. Seeded once at boot by loadFlagsInto and never written
 *  again - toggling beta requires an app restart, so there is nothing to react to. */
export const flagsAtom = atom<FlagMap>({});

/** Read one flag. Fails closed: an unknown name, and the window before the IPC round-trip
 *  completes, both read false. A feature that flickers on during boot would be worse than one
 *  that never appears. */
export function useFlag(name: string): boolean {
  return useAtomValue(flagsAtom)[name] === true;
}

/** Seed the atom from the main process. Never throws - if the call fails every flag stays off,
 *  which is the safe state. */
export async function loadFlagsInto(
  store: JotaiStore,
  api: { get(): Promise<FlagMap> },
): Promise<void> {
  try {
    store.set(flagsAtom, await api.get());
  } catch {
    console.warn('[loadkit] could not load feature flags, all features off');
  }
}
