import { join } from 'node:path';
import { createJsonFileStore, type FsLike } from './token-store';
import type { ManualGame } from '../shared/types';

export interface ManualGamesDeps {
  userDataDir: string;
  fs: FsLike;
}

function manualGamesPath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'manual-games.json');
}

function store(deps: ManualGamesDeps) {
  return createJsonFileStore<ManualGame[]>({ path: manualGamesPath(deps.userDataDir), fs: deps.fs });
}

/** Manually-added games (Task 1 of the add-a-game feature) persisted as plain JSON, mirroring
 *  token-store's createJsonFileStore: injected fs, fail-soft (missing/corrupt file → []). */
export function readManualGames(deps: ManualGamesDeps): ManualGame[] {
  return store(deps).read() ?? [];
}

export function addManualGame(deps: ManualGamesDeps, rec: ManualGame): void {
  store(deps).write([...readManualGames(deps), rec]);
}

export function removeManualGame(deps: ManualGamesDeps, id: string): void {
  store(deps).write(readManualGames(deps).filter((g) => g.id !== id));
}
