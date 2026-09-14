import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createJsonFileStore, type FsLike } from '../token-store';
import type { StepEntry } from '../../shared/types';
import type { JournalRecord } from './types';

/** Same fs surface manual-games-store/token-store use, plus mkdirSync — the apply journal's
 *  parent dir isn't guaranteed to exist yet at write time (unlike manual-games-store, nothing
 *  else in this task creates it at app-ready), so the store must ensure it itself rather than
 *  rely on caller boot order. A swallowed ENOENT on write is a silent failure (the manual-games
 *  hardening lesson, apps/loadkit-desktop/src/main/index.ts's manualGamesDeps). */
export interface JournalFsLike extends FsLike {
  mkdirSync(p: string, opts?: { recursive?: boolean }): void;
}

export interface JournalDeps {
  userDataDir: string;
  fs: JournalFsLike;
}

function journalPath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'apply-journal.json');
}

function store(deps: JournalDeps) {
  return createJsonFileStore<JournalRecord[]>({ path: journalPath(deps.userDataDir), fs: deps.fs });
}

/** Stable hash of the steps array — used to detect "this recipe's applied behavior changed
 *  upstream" (recipeApplyStatus, Task 4). STEPS ARE THE SOLE SOURCE OF TRUTH: a RecipeEntry's
 *  prose fields (introText/caveatsText/problem/...) are never passed in here at all, so editing
 *  them can never move this hash — only a step's own fields (kind/configValue/artifact/etc.,
 *  including its `note`) can. */
export function hashSteps(steps: StepEntry[]): string {
  return createHash('sha256').update(JSON.stringify(steps)).digest('hex');
}

/** Fail-soft over `userData/loadkit/apply-journal.json`, mirroring manual-games-store.ts /
 *  token-store's createJsonFileStore: missing or corrupt file reads as []. */
export function readJournal(deps: JournalDeps): JournalRecord[] {
  return store(deps).read() ?? [];
}

function ensureDir(deps: JournalDeps): void {
  deps.fs.mkdirSync(dirname(journalPath(deps.userDataDir)), { recursive: true });
}

/** A canonical recipe can apply to multiple store copies. Keep their backups separate.
 *  Existing records already carry gameKey, so this needs no destructive migration. */
export function upsertJournal(deps: JournalDeps, rec: JournalRecord): void {
  ensureDir(deps);
  const rest = readJournal(deps).filter((r) => r.recipeId !== rec.recipeId || r.gameKey !== rec.gameKey);
  store(deps).write([...rest, rec]);
}

export function removeJournal(deps: JournalDeps, recipeId: string, gameKey: string): void {
  ensureDir(deps);
  store(deps).write(readJournal(deps).filter((r) => r.recipeId !== recipeId || r.gameKey !== gameKey));
}
