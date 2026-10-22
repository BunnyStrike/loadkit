import type { ManagedGameInstall, ManagedGameInstallState } from '../shared/game-install';
import type { GameStatus } from '../shared/types';

// One cached status per library game (keyed like everywhere else: libraryGameKey, `store:appId`).
// The Games grid and filters read this instead of asking about each tile: pure computation from
// injected facts, recomputed only after invalidate() so rendering never touches disk.

export interface GameStatusDeps {
  listManagedJobs(): ManagedGameInstall[];
  /** Every apply-journal record, read ONCE per compute (not per game). gameKey is already `store:appId`. */
  journalRecords(): { gameKey: string; recipeId: string; recoveryNeeded: boolean }[];
  applicableRecipeIds(gameKey: string): string[];
  gameKeys(): string[];
  /** Coalescing window for pushes (default 250 ms), so install progress ticks don't flood the renderer. */
  pushDelayMs?: number;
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
    const recovery = new Set<string>();
    const appliedBy = new Map<string, Set<string>>();
    for (const record of deps.journalRecords()) {
      if (record.recoveryNeeded) recovery.add(record.gameKey);
      const set = appliedBy.get(record.gameKey) ?? new Set<string>();
      set.add(record.recipeId); appliedBy.set(record.gameKey, set);
    }
    const keys = new Set([...deps.gameKeys(), ...jobs.keys()]);
    const result: Record<string, GameStatus> = {};
    for (const key of keys) {
      const own = jobs.get(key) ?? [];
      const running = own.find(job => ACTIVE.has(job.state));
      const applied = appliedBy.get(key) ?? new Set<string>();
      const unappliedFixIds = [...new Set(deps.applicableRecipeIds(key))].filter(id => !applied.has(id));
      result[key] = {
        ...(running ? { installing: { percent: Math.floor(running.progress?.percent ?? 0), ...(running.state === 'queued' ? { queued: true } : {}) } } : {}),
        needsRepair: recovery.has(key) || own.some(job => job.state === 'recovery-needed'),
        // Only Epic managed installs know about newer builds.
        updateReady: own.some(job => job.store === 'epic' && !!job.updateAvailable),
        unappliedFixes: unappliedFixIds.length,
        unappliedFixIds,
      };
    }
    return result;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastPushed: string | undefined;
  function push() {
    timer = undefined;
    const next = service.get();
    const serialized = JSON.stringify(next);
    if (serialized === lastPushed) return;
    lastPushed = serialized;
    for (const cb of [...listeners]) { try { cb(next); } catch { /* observer only */ } }
  }
  const service: GameStatusService = {
    get() { return cache ??= compute(); },
    // The cache drops at once (get() is never stale); the push is coalesced and skipped when nothing changed.
    invalidate() {
      cache = undefined;
      if (!listeners.size || timer) return;
      timer = setTimeout(push, deps.pushDelayMs ?? 250);
    },
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
  return service;
}
