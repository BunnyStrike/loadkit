import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { LibraryGame } from '@shared/types';
import { useLaunchSummary } from './useLaunchSummary';

const epic = { installed: { appId: 'aw2', name: 'Alan Wake 2', installDir: '/g/aw2', store: 'epic' }, game: null, applicableRecipes: [] } as unknown as LibraryGame;
const steam = { ...epic, installed: { ...epic.installed, store: 'steam' } } as LibraryGame;

beforeEach(() => { (window as any).loadkit = {}; });

describe('useLaunchSummary', () => {
  it('names the current Proton build once the view loads', async () => {
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => ({ runners: [
      { id: 'a', label: 'GE-Proton10-4', current: true }, { id: 'b', label: 'Proton 9', current: false }] })) };
    const { result } = renderHook(() => useLaunchSummary(epic));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual({ runnerLabel: 'GE-Proton10-4' }));
  });
  it('stays null for a null view, no current runner, or a store without launch profiles', async () => {
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => null) };
    const a = renderHook(() => useLaunchSummary(epic));
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => ({ runners: [{ id: 'a', label: 'X', current: false }] })) };
    const b = renderHook(() => useLaunchSummary(epic));
    const c = renderHook(() => useLaunchSummary(steam));
    await new Promise((r) => setTimeout(r, 0));
    expect([a.result.current, b.result.current, c.result.current]).toEqual([null, null, null]);
  });
  it('stays null when the current runner has an empty label', async () => {
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => ({ runners: [{ id: 'a', label: '', current: true }] })) };
    const { result } = renderHook(() => useLaunchSummary(epic));
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current).toBeNull();
  });
});
