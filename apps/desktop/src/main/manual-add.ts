import { dirname } from 'node:path';
import type { InstalledGame, ManualGame } from '../shared/types';

export type BuildManualGameResult = { ok: true; game: ManualGame } | { ok: false; reason: 'missing-executable' };

export interface BuildManualGameDeps {
  exists: (p: string) => boolean;
  basename: (p: string) => string;
  makeId: () => string;
}

/** The `loadkit:addManualGame` IPC handler's actual logic, factored out so it's unit-testable
 *  without Electron's dialog/fs (same shape as launch/game-launch.ts's launchGame): the ONLY
 *  source of `input.exec` is the native file dialog (loadkit:pickGameExecutable), but this still
 *  re-validates `exists` rather than trusting the renderer's round-trip. `basename`/`makeId` are
 *  injected (node:path's `parse(p).name` and node:crypto's `randomUUID` in the real handler) so
 *  this stays a pure function under test. */
export function buildManualGame(input: { exec: string; name?: string }, deps: BuildManualGameDeps): BuildManualGameResult {
  if (!deps.exists(input.exec)) return { ok: false, reason: 'missing-executable' };
  const name = input.name && input.name.length > 0 ? input.name : deps.basename(input.exec);
  return { ok: true, game: { id: deps.makeId(), name, exec: input.exec } };
}

/** Maps persisted ManualGame records onto the same InstalledGame shape the Steam/Epic scanners
 *  produce, so `getGameLibrary`'s join sees one uniform list. `appId` MUST equal `ManualGame.id`
 *  — it's the seam `loadkit:launchGame`'s `store === 'manual'` branch (launch/game-launch.ts,
 *  Task 2) resolves back to the ManualGame record by id. No Steam-cache art exists for a manual
 *  entry; CoverArt falls back to the name, which is why this needs no art enrichment step. */
export function manualGamesToInstalled(games: ManualGame[]): InstalledGame[] {
  return games.map((m) => ({ appId: m.id, name: m.name, installDir: dirname(m.exec), store: 'manual' as const }));
}
