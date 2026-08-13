import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { ReactNode } from 'react';
import type { FlagName } from '@shared/flags';
import { betaOptInAtom, flagsAtom, loadFlagsInto, useFlag } from './flags';

const wrap = (store: ReturnType<typeof createStore>) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };

describe('useFlag', () => {
  it('is false for a flag that is off', () => {
    const store = createStore();
    store.set(flagsAtom, { minecraftTiles: false });
    const { result } = renderHook(() => useFlag('minecraftTiles'), { wrapper: wrap(store) });
    expect(result.current).toBe(false);
  });

  it('is true for a flag that is on', () => {
    const store = createStore();
    store.set(flagsAtom, { minecraftTiles: true });
    const { result } = renderHook(() => useFlag('minecraftTiles'), { wrapper: wrap(store) });
    expect(result.current).toBe(true);
  });

  // Fail closed. Before the IPC round-trip completes the map is empty, and an unknown name must
  // read as false rather than undefined - a feature briefly appearing during boot would be worse
  // than it appearing never.
  it('is false for an unknown flag and before the map loads', () => {
    const store = createStore();
    // The cast is deliberate: useFlag takes FlagName, so a stale name is normally a COMPILE
    // error. It simulates one surviving anyway (a flag retired after this call site was
    // written) and pins the runtime behaviour - still false, never undefined.
    const { result } = renderHook(() => useFlag('neverDeclared' as FlagName), { wrapper: wrap(store) });
    expect(result.current).toBe(false);
  });
});

describe('loadFlagsInto', () => {
  it('seeds the atom from the main process', async () => {
    const store = createStore();
    await loadFlagsInto(store, {
      get: () => Promise.resolve({ flags: { minecraftTiles: true }, betaOptIn: false }),
    });
    expect(store.get(flagsAtom)).toEqual({ minecraftTiles: true });
  });

  // The opt-in is the half of the payload no flag can carry, and Settings' switch is drawn from
  // it. Dropping it here is how the switch ends up disagreeing with the file on disk.
  it('seeds the persisted beta opt-in', async () => {
    const store = createStore();
    await loadFlagsInto(store, { get: () => Promise.resolve({ flags: {}, betaOptIn: true }) });
    expect(store.get(betaOptInAtom)).toBe(true);
  });

  // A failed IPC call must leave every flag off AND beta reading false, not crash the renderer
  // at boot.
  it('leaves flags empty and beta off when the call fails', async () => {
    const store = createStore();
    const get = vi.fn().mockRejectedValue(new Error('no ipc'));
    await loadFlagsInto(store, { get });
    expect(store.get(flagsAtom)).toEqual({});
    expect(store.get(betaOptInAtom)).toBe(false);
  });

  // Same fail-closed rule for a payload that arrives but is the wrong shape - an older main
  // process still answering with a bare map, say. Neither half may be trusted into place.
  it('stays fail-closed on a malformed payload', async () => {
    const store = createStore();
    const get = vi.fn().mockResolvedValue({ minecraftTiles: true });
    await loadFlagsInto(store, { get });
    expect(store.get(flagsAtom)).toEqual({});
    expect(store.get(betaOptInAtom)).toBe(false);
  });
});
