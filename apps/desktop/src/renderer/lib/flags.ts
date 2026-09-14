import { atom, useAtomValue, type createStore } from 'jotai';
import type { FlagMap, FlagName, FlagState } from '@shared/flags';

type JotaiStore = ReturnType<typeof createStore>;

/** Resolved flags for this session. Seeded once at boot by loadFlagsInto and never written
 *  again - toggling beta requires an app restart, so there is nothing to react to. */
export const flagsAtom = atom<FlagMap>({});

/** The persisted beta opt-in, as saved. Separate from flagsAtom because it is not a flag: no
 *  beta-stage flag is declared today, so the resolved map cannot carry it, and Settings has
 *  nothing else to render its switch from. Seeded at boot, and rewritten by Settings after a
 *  CONFIRMED save so the switch keeps telling the truth if the screen is re-entered. Flags
 *  themselves still do not move mid-session - that is what the restart notice is for. */
export const betaOptInAtom = atom(false);

/** Read one flag. `FlagName`, not `string`: a typo is then a compile error instead of a silent
 *  false, and deleting a retired flag's spec turns its stale call sites into type errors rather
 *  than leaving them permanently off with nothing to notice.
 *
 *  Fails closed: an unknown name, and the window before the IPC round-trip completes, both read
 *  false. A feature that flickers on during boot would be worse than one that never appears. */
export function useFlag(name: FlagName): boolean {
  return useAtomValue(flagsAtom)[name] === true;
}

/** Seed the atoms from the main process. Never throws - if the call fails, or answers with
 *  something malformed, every flag stays off and beta reads false, which is the safe state. */
export async function loadFlagsInto(
  store: JotaiStore,
  api: { get(): Promise<FlagState> },
): Promise<void> {
  try {
    // Treated as untrusted wire data despite the type: it crossed a process boundary, and the
    // fail-closed defaults are only worth having if a malformed payload cannot bypass them.
    const state: Partial<FlagState> | null | undefined = await api.get();
    store.set(flagsAtom, state?.flags ?? {});
    store.set(betaOptInAtom, state?.betaOptIn === true);
  } catch {
    console.warn('[loadkit] could not load feature flags, all features off');
  }
}
