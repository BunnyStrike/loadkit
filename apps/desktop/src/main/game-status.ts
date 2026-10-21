import type { ManagedGameInstall, ManagedGameInstallState } from '../shared/game-install';
import type { GameStatus } from '../shared/types';

// One cached status per library game (keyed like everywhere else: libraryGameKey, `store:appId`).
// The Games grid and filters read this instead of asking about each tile: pure computation from
// injected facts, recomputed only after invalidate() so rendering never touches disk.

export interface GameStatusDeps {
  listManagedJobs(): ManagedGameInstall[];
  listRecovery(): { gameKey: string; recoveryNeeded: boolean }[];
  applicableRecipeIds(gameKey: string): string[];
  appliedRecipeIds(gameKey: string): string[];
  gameKeys(): string[];
}

export interface GameStatusService {
  get(): Record<string, GameStatus>;
  invalidate(): void;
  onChange(cb: (statuses: Record<string, GameStatus>) => void): () => void;
}

const ACTIVE: ReadonlySet<ManagedGameInstallState> = new Set(['queued', 'preflight', 'downloading', 'adopting', 'verifying', 'configuring']);

export function createGameStatusService(deps: GameStatusDeps): GameStatusService {
  let cache: Record<string, GameStatus> | undefined;
  const listeners = new Set<(statuses: Record<string, GameStatus>) => void>();

  function compute(): Record<string, GameStatus> {
    const jobs = new Map<string, ManagedGameInstall[]>();
    for (const job of deps.listManagedJobs()) {
      const key = `${job.store}:${job.gameId}`;
      jobs.set(key, [...(jobs.get(key) ?? []), job]);
    }
    const recovery = new Set(deps.listRecovery().filter(r => r.recoveryNeeded).map(r => r.gameKey));
    const keys = new Set([...deps.gameKeys(), ...jobs.keys()]);
    const result: Record<string, GameStatus> = {};
    for (const key of keys) {
      const own = jobs.get(key) ?? [];
      const running = own.find(job => ACTIVE.has(job.state));
      const applied = new Set(deps.appliedRecipeIds(key));
      result[key] = {
        ...(running ? { installing: { percent: running.progress?.percent ?? 0 } } : {}),
        needsRepair: recovery.has(key) || own.some(job => job.state === 'recovery-needed'),
        // Only Epic managed installs know about newer builds.
        updateReady: own.some(job => job.store === 'epic' && !!job.updateAvailable),
        unappliedFixes: deps.applicableRecipeIds(key).filter(id => !applied.has(id)).length,
      };
    }
    return result;
  }

  return {
    get() { return cache ??= compute(); },
    invalidate() {
      cache = undefined;
      if (!listeners.size) return;
      const next = this.get();
      for (const cb of [...listeners]) { try { cb(next); } catch { /* observer only */ } }
    },
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
}
