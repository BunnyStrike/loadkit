import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { ReactNode } from 'react';
import { flagsAtom, loadFlagsInto, useFlag } from './flags';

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
    const { result } = renderHook(() => useFlag('neverDeclared'), { wrapper: wrap(store) });
    expect(result.current).toBe(false);
  });
});

describe('loadFlagsInto', () => {
  it('seeds the atom from the main process', async () => {
    const store = createStore();
    await loadFlagsInto(store, { get: () => Promise.resolve({ minecraftTiles: true }) });
    expect(store.get(flagsAtom)).toEqual({ minecraftTiles: true });
  });

  // A failed IPC call must leave every flag off, not crash the renderer at boot.
  it('leaves flags empty when the call fails', async () => {
    const store = createStore();
    const get = vi.fn().mockRejectedValue(new Error('no ipc'));
    await loadFlagsInto(store, { get });
    expect(store.get(flagsAtom)).toEqual({});
  });
});
