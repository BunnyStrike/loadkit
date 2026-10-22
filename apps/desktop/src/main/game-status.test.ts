import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedGameInstall } from '../shared/game-install';
import { createGameStatusService, type GameStatusDeps } from './game-status';

const job = (over: Partial<ManagedGameInstall>): ManagedGameInstall => ({
  id: 'j1', store: 'gog', gameId: '1', name: 'G', state: 'ready', installDir: '/g', progress: null, ...over,
});
function make(over: Partial<GameStatusDeps> = {}) {
  const deps: GameStatusDeps = {
    listManagedJobs: () => [], journalRecords: () => [], applicableRecipeIds: () => [],
    gameKeys: () => ['gog:1'], ...over,
  };
  return { deps, service: createGameStatusService(deps) };
}

describe('game status service', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('reports a downloading GOG job as installing with its percent', () => {
    const { service } = make({ listManagedJobs: () => [job({ state: 'downloading', progress: { writtenBytes: 42, totalBytes: 100, percent: 42 } })] });
    expect(service.get()['gog:1'].installing).toEqual({ percent: 42 });
  });
  it('flags needsRepair from a recovery-needed job or a recovery entry', () => {
    expect(make({ listManagedJobs: () => [job({ state: 'recovery-needed' })] }).service.get()['gog:1'].needsRepair).toBe(true);
    expect(make({ journalRecords: () => [{ gameKey: 'gog:1', recipeId: 'x', recoveryNeeded: true }] }).service.get()['gog:1'].needsRepair).toBe(true);
    expect(make().service.get()['gog:1'].needsRepair).toBe(false);
  });
  it('sets updateReady for Epic updateAvailable only', () => {
    const epic = make({ gameKeys: () => ['epic:A'], listManagedJobs: () => [job({ store: 'epic', gameId: 'A', updateAvailable: 'b2' })] });
    expect(epic.service.get()['epic:A'].updateReady).toBe(true);
    const gog = make({ listManagedJobs: () => [job({ updateAvailable: 'b2' })] });
    expect(gog.service.get()['gog:1'].updateReady).toBe(false);
  });
  it('counts applicable recipes not yet applied', () => {
    const { service } = make({ applicableRecipeIds: () => ['a', 'b', 'c'], journalRecords: () => [{ gameKey: 'gog:1', recipeId: 'b', recoveryNeeded: false }] });
    expect(service.get()['gog:1'].unappliedFixes).toBe(2);
    expect(service.get()['gog:1'].unappliedFixIds).toEqual(['a', 'c']);
  });
  it('caches until invalidated, then recomputes and notifies once', () => {
    vi.useFakeTimers();
    const applicable = vi.fn(() => ['a']);
    const { service } = make({ applicableRecipeIds: applicable });
    const cb = vi.fn();
    service.onChange(cb);
    service.get(); service.get();
    expect(applicable).toHaveBeenCalledTimes(1);
    service.invalidate();
    vi.advanceTimersByTime(300);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(applicable).toHaveBeenCalledTimes(2);
    service.get();
    expect(applicable).toHaveBeenCalledTimes(2);
  });
  it('reads the journal once per compute regardless of game count', () => {
    const records = vi.fn(() => [{ gameKey: 'gog:1', recipeId: 'a', recoveryNeeded: false }]);
    const { service } = make({ gameKeys: () => Array.from({ length: 50 }, (_, i) => `gog:${i}`), journalRecords: records });
    service.get();
    expect(records).toHaveBeenCalledTimes(1);
  });
  it('coalesces rapid invalidations into one push', () => {
    vi.useFakeTimers();
    let n = 0;
    const { service } = make({ applicableRecipeIds: () => ['a'.repeat(++n)] });
    const cb = vi.fn();
    service.onChange(cb);
    for (let i = 0; i < 5; i++) service.invalidate();
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(cb).toHaveBeenCalledTimes(1);
  });
  it('skips a push whose map equals the last pushed one', () => {
    vi.useFakeTimers();
    const { service } = make({ applicableRecipeIds: () => ['a'] });
    const cb = vi.fn();
    service.onChange(cb);
    service.invalidate(); vi.advanceTimersByTime(300);
    service.invalidate(); vi.advanceTimersByTime(300);
    expect(cb).toHaveBeenCalledTimes(1);
  });
  it('does not push again when only the fractional percent changes', () => {
    vi.useFakeTimers();
    let percent = 42.1;
    const { service } = make({ listManagedJobs: () => [job({ state: 'downloading', progress: { writtenBytes: 1, totalBytes: 100, percent } })] });
    const cb = vi.fn();
    service.onChange(cb);
    service.invalidate(); vi.advanceTimersByTime(300);
    percent = 42.9;
    service.invalidate(); vi.advanceTimersByTime(300);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(service.get()['gog:1'].installing).toEqual({ percent: 42 });
  });
  it('marks a queued job as queued', () => {
    const { service } = make({ listManagedJobs: () => [job({ state: 'queued' })] });
    expect(service.get()['gog:1'].installing).toEqual({ percent: 0, queued: true });
  });
  it('stops notifying after unsubscribe', () => {
    vi.useFakeTimers();
    const { service } = make();
    const cb = vi.fn();
    service.onChange(cb)();
    service.invalidate(); vi.advanceTimersByTime(300);
    expect(cb).not.toHaveBeenCalled();
  });
});
