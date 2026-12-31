import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { GameLibraryEntry } from '@shared/types';
import { __resetHomeGamesCache, markHomeGamesStale, useHomeGames } from './useHomeGames';

const win = window as unknown as { loadkit?: unknown };
afterEach(() => { delete win.loadkit; __resetHomeGamesCache(); });

const game = (appId: string, name: string): GameLibraryEntry => ({
  installed: { appId, name, installDir: '/g', store: 'steam' }, game: null, applicableRecipes: [],
});
const LIB = [game('1', 'Hades II'), game('2', 'Balatro')];

describe('useHomeGames', () => {
  // Review finding: focus used to rescan every store (plus account libraries and art over the
  // network). A player coming back from a game only needs the launch log refreshed.
  it('refreshes only the launch log on window focus, not the whole library', async () => {
    const getGameLibrary = vi.fn(async () => LIB);
    const getGameRecents = vi.fn(async () => [{ key: 'steam:1', at: '2026-09-22T10:00:00Z' }]);
    win.loadkit = { getGameLibrary, getGameRecents };
    const { result } = renderHook(() => useHomeGames());
    await waitFor(() => expect(result.current.recent.map((r) => r.entry.installed?.name)).toEqual(['Hades II']));

    getGameRecents.mockResolvedValue([{ key: 'steam:2', at: '2026-09-22T12:00:00Z' }, { key: 'steam:1', at: '2026-09-22T10:00:00Z' }]);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current.recent[0].entry.installed?.name).toBe('Balatro'));
    expect(getGameLibrary).toHaveBeenCalledTimes(1);
  });

  it('starts a remounted Home from the last answer, so it has a focus target at once', async () => {
    win.loadkit = { getGameLibrary: vi.fn(async () => LIB), getGameRecents: vi.fn(async () => [{ key: 'steam:1', at: '2026-09-22T10:00:00Z' }]) };
    const first = renderHook(() => useHomeGames());
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    first.unmount();
    const second = renderHook(() => useHomeGames());
    expect(second.result.current.loaded).toBe(true);
    expect(second.result.current.recent[0].entry.installed?.name).toBe('Hades II');
  });

  it('rescans at once when a pushed test game arrives or goes', async () => {
    let changed = () => {};
    const getGameLibrary = vi.fn(async () => LIB);
    win.loadkit = { getGameLibrary, getGameRecents: vi.fn(async () => []), onLibraryChanged: (l: () => void) => { changed = l; return () => {}; } };
    const { result } = renderHook(() => useHomeGames());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    getGameLibrary.mockResolvedValue([...LIB, game('3', 'My Game (dev)')]);
    act(() => changed());
    await waitFor(() => expect(result.current.summary.total).toBe(3));
  });

  // A mod added to the library, installed or removed changes Home's Mods shelf; the cache must not hide that for five minutes.
  it('rescans the library on the next visit after something marked it stale', async () => {
    const getGameLibrary = vi.fn(async () => LIB);
    win.loadkit = { getGameLibrary, getGameRecents: vi.fn(async () => []) };
    const first = renderHook(() => useHomeGames());
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    first.unmount();
    renderHook(() => useHomeGames()).unmount();
    expect(getGameLibrary).toHaveBeenCalledTimes(1); // a fresh cache is trusted
    markHomeGamesStale();
    const third = renderHook(() => useHomeGames());
    await waitFor(() => expect(getGameLibrary).toHaveBeenCalledTimes(2));
    third.unmount();
  });

  it('puts mods on their own list, out of every game list and out of the library count', async () => {
    const mod = (appId: string, inLibrary: boolean): GameLibraryEntry => ({
      installed: { appId, name: appId, installDir: '/g', store: 'mod' }, game: null, applicableRecipes: [],
      mod: { inLibrary, halfLifeInstalled: true, catalogState: 'listed', art: {} },
    });
    win.loadkit = {
      getGameLibrary: vi.fn(async () => [...LIB, mod('they-hunger', true), mod('poke646', false)]),
      getGameRecents: vi.fn(async () => [{ key: 'mod:they-hunger', at: '2026-09-22T12:00:00Z' }]),
    };
    const { result } = renderHook(() => useHomeGames());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.mods.map((m) => m.installed?.name)).toEqual(['they-hunger']);
    expect(result.current.recent).toEqual([]);
    expect(result.current.installedHere.map((g) => g.installed.name)).toEqual(['Hades II', 'Balatro']);
    expect(result.current.summary).toEqual({ total: 2, byStore: [['steam', 2]] });
  });

  // Review finding: overlapping loads could land out of order and put an older game back on
  // the banner.
  it('never lets a slower, older answer overwrite a newer one', async () => {
    let resolveSlow: (v: { key: string; at: string }[]) => void = () => {};
    const getGameRecents = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }))
      .mockResolvedValue([{ key: 'steam:2', at: '2026-09-22T12:00:00Z' }]);
    win.loadkit = { getGameLibrary: vi.fn(async () => LIB), getGameRecents };
    const { result } = renderHook(() => useHomeGames());
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current.recent[0]?.entry.installed?.name).toBe('Balatro'));
    await act(async () => { resolveSlow([{ key: 'steam:1', at: '2026-09-22T10:00:00Z' }]); });
    expect(result.current.recent[0].entry.installed?.name).toBe('Balatro');
  });

  const withRecipes = (e: GameLibraryEntry, n: number): GameLibraryEntry => ({
    ...e, applicableRecipes: Array.from({ length: n }, (_, i) =>
      ({ id: `r${i}`, title: `r${i}`, category: 'fix', riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [] } as never)),
  });

  it('exposes helpWith from the same library scan, installed first', async () => {
    const owned = { installed: null, owned: { appId: '9', name: 'Owned', store: 'gog' }, game: null, applicableRecipes: [] } as unknown as GameLibraryEntry;
    win.loadkit = {
      getGameLibrary: vi.fn(async () => [withRecipes(owned, 3), withRecipes(game('1', 'Hades II'), 2), game('2', 'Balatro')]),
      getGameRecents: vi.fn(async () => []),
    };
    const { result } = renderHook(() => useHomeGames());
    await waitFor(() => expect(result.current.helpWith.map((e) => (e.installed ?? (e as any).owned).name))
      .toEqual(['Hades II', 'Owned']));
  });
});
