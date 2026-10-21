import { describe, expect, it, vi } from 'vitest';
import type { ManagedGameInstall } from '../shared/game-install';
import { createGameStatusService, type GameStatusDeps } from './game-status';

const job = (over: Partial<ManagedGameInstall>): ManagedGameInstall => ({
  id: 'j1', store: 'gog', gameId: '1', name: 'G', state: 'ready', installDir: '/g', progress: null, ...over,
});
function make(over: Partial<GameStatusDeps> = {}) {
  const deps: GameStatusDeps = {
    listManagedJobs: () => [], listRecovery: () => [], applicableRecipeIds: () => [], appliedRecipeIds: () => [],
    gameKeys: () => ['gog:1'], ...over,
  };
  return { deps, service: createGameStatusService(deps) };
}

describe('game status service', () => {
  it('reports a downloading GOG job as installing with its percent', () => {
    const { service } = make({ listManagedJobs: () => [job({ state: 'downloading', progress: { writtenBytes: 42, totalBytes: 100, percent: 42 } })] });
    expect(service.get()['gog:1'].installing).toEqual({ percent: 42 });
  });
  it('flags needsRepair from a recovery-needed job or a recovery entry', () => {
    expect(make({ listManagedJobs: () => [job({ state: 'recovery-needed' })] }).service.get()['gog:1'].needsRepair).toBe(true);
    expect(make({ listRecovery: () => [{ gameKey: 'gog:1', recoveryNeeded: true }] }).service.get()['gog:1'].needsRepair).toBe(true);
    expect(make().service.get()['gog:1'].needsRepair).toBe(false);
  });
  it('sets updateReady for Epic updateAvailable only', () => {
    const epic = make({ gameKeys: () => ['epic:A'], listManagedJobs: () => [job({ store: 'epic', gameId: 'A', updateAvailable: 'b2' })] });
    expect(epic.service.get()['epic:A'].updateReady).toBe(true);
    const gog = make({ listManagedJobs: () => [job({ updateAvailable: 'b2' })] });
    expect(gog.service.get()['gog:1'].updateReady).toBe(false);
  });
  it('counts applicable recipes not yet applied', () => {
    const { service } = make({ applicableRecipeIds: () => ['a', 'b', 'c'], appliedRecipeIds: () => ['b'] });
    expect(service.get()['gog:1'].unappliedFixes).toBe(2);
  });
  it('caches until invalidated, then recomputes and notifies once', () => {
    const applicable = vi.fn(() => ['a']);
    const { service } = make({ applicableRecipeIds: applicable });
    const cb = vi.fn();
    service.onChange(cb);
    service.get(); service.get();
    expect(applicable).toHaveBeenCalledTimes(1);
    service.invalidate();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(applicable).toHaveBeenCalledTimes(2);
    service.get();
    expect(applicable).toHaveBeenCalledTimes(2);
  });
  it('stops notifying after unsubscribe', () => {
    const { service } = make();
    const cb = vi.fn();
    service.onChange(cb)();
    service.invalidate();
    expect(cb).not.toHaveBeenCalled();
  });
});
