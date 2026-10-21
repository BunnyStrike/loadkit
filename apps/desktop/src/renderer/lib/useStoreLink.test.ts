import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { GogAccountApi, GogLibraryState } from '@shared/gog';
import { linkChip, useStoreLink } from './useStoreLink';

const conn = (status: 'ready' | 'never' | 'error' | 'expired') => ({ userId: '7', username: 'Fixture', status, lastSyncedAt: null });
const lib = (over: Partial<GogLibraryState> = {}): GogLibraryState => ({ available: true, source: 'cache', connection: conn('ready'), games: [], ...over });

function api(state: GogLibraryState): GogAccountApi {
  return { getLibrary: vi.fn(async () => state), connect: vi.fn(), confirm: vi.fn(), cancel: vi.fn(async () => {}), refresh: vi.fn(async () => state),
    disconnect: vi.fn(async () => {}), save: vi.fn(async () => state), disconnectEverywhere: vi.fn(async () => {}) } as unknown as GogAccountApi;
}
afterEach(() => { vi.useRealTimers(); });

describe('linkChip', () => {
  it('maps connection state to the shared chips', () => {
    expect(linkChip(lib(), false)).toEqual({ tone: 'success', label: 'Connected' });
    expect(linkChip(lib({ connection: conn('expired') }), false)).toEqual({ tone: 'warn', label: 'Sign in again' });
    expect(linkChip(lib({ connection: null }), false)).toEqual({ tone: 'neutral', label: 'Not connected' });
    expect(linkChip(lib({ connection: conn('error') }), false)).toEqual({ tone: 'danger', label: 'Problem' });
    expect(linkChip(null, true)).toEqual({ tone: 'danger', label: 'Problem' });
  });
});

describe('useStoreLink', () => {
  it('reports the chip and one primary for each state', async () => {
    const cases: [GogLibraryState, string, string][] = [
      [lib(), 'Connected', 'Refresh GOG library'],
      [lib({ connection: conn('expired') }), 'Sign in again', 'Sign in to GOG again'],
      [lib({ connection: null }), 'Not connected', 'Connect GOG'],
      [lib({ connection: conn('error') }), 'Problem', 'Refresh GOG library'],
    ];
    for (const [state, chip, primary] of cases) {
      const { result, unmount } = renderHook(() => useStoreLink(api(state), { store: 'gog', label: 'GOG', focusKey: 'gog', syncEnabled: true }));
      await waitFor(() => expect(result.current.state).not.toBeNull());
      expect(result.current.chip.label).toBe(chip);
      expect(result.current.primary?.label).toBe(primary);
      unmount();
    }
  });

  it('polls only while Epic is in the never state', async () => {
    vi.useFakeTimers();
    const neverApi = api(lib({ connection: conn('never') }));
    const epic = renderHook(() => useStoreLink(neverApi, { store: 'epic', label: 'Epic', focusKey: 'epic', syncEnabled: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(neverApi.getLibrary).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(neverApi.getLibrary).toHaveBeenCalledTimes(2);
    epic.unmount();

    const readyApi = api(lib());
    const ready = renderHook(() => useStoreLink(readyApi, { store: 'epic', label: 'Epic', focusKey: 'epic', syncEnabled: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(readyApi.getLibrary).toHaveBeenCalledTimes(1);
    ready.unmount();

    const gogApi = api(lib({ connection: conn('never') }));
    const gog = renderHook(() => useStoreLink(gogApi, { store: 'gog', label: 'GOG', focusKey: 'gog', syncEnabled: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(gogApi.getLibrary).toHaveBeenCalledTimes(1);
    gog.unmount();
  });
});
