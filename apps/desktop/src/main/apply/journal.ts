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

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const IDENTITY_ARTIFACT_KEYS = ['artifact', 'prefixExecArtifact'] as const;
/** What a step DOES, independent of how a catalog describes it: key order is ignored and an
 *  artifact is reduced to the bytes it fetches (url + sha256), dropping display-only fields
 *  (name, mutates, undo) and the signed-catalog bookkeeping. */
export function stepsIdentityHash(steps: StepEntry[]): string {
  const reduced = steps.map((step) => {
    const copy: Record<string, unknown> = { ...step };
    for (const key of IDENTITY_ARTIFACT_KEYS) {
      const artifact = copy[key] as { originUrl?: string; hostedUrl?: string; sha256?: string } | undefined;
      if (artifact) copy[key] = { url: artifact.hostedUrl ?? artifact.originUrl, sha256: artifact.sha256 };
    }
    return copy;
  });
  return createHash('sha256').update(canonicalJson(reduced)).digest('hex');
}

/** Journal records written while the unsigned legacy games feed was the catalog hashed that
 *  feed's step JSON (hashSteps), which the signed catalog cannot reproduce: it has no artifact
 *  display name / mutates / undo and spells some fields differently. Without a bridge, every
 *  recipe a user already applied would flip to "updated upstream" on the first signed-catalog
 *  launch. Each entry maps the legacy feed's exact hash to the stepsIdentityHash of the same
 *  steps, taken from the live legacy feed on 2026-10-13; it only matches while the signed
 *  steps still do the same thing (same files, same hashes). New applies record hashSteps. */
const LEGACY_FEED_STEP_HASHES: Readonly<Record<string, string>> = {
  // dead-space-2-markerpatch
  'ba6bd6278da5958306cbe7f1f76cd99d9f6dcf98c199e56d81e2a9b17ae333cb': '709d56726067aa8e2cc8e35d9bf3b60db2f0f0603f4bef8bc25304cf7067e0b7',
  // dead-space-2-xteather
  'ba26592229ff6a4a3534416ca9e04203697c5a0e5bb1b8947a25d78eaab2dc8b': '86811be4574a8740b2871a29ddcea9e82722582714576f86a99af8513d215dba',
};

/** Whether a journal record's `stepsHash` still describes these steps. */
export function stepsHashMatches(recorded: string, steps: StepEntry[]): boolean {
  if (recorded === hashSteps(steps)) return true;
  const identity = LEGACY_FEED_STEP_HASHES[recorded];
  return identity !== undefined && identity === stepsIdentityHash(steps);
}

/** The journal's `automatic` mark for an apply happening now. Finishing or repairing steps a person already applied
 *  stays theirs; new steps, or a first apply, belong to whoever started this one. */
export function automaticMark(previous: JournalRecord | undefined, steps: StepEntry[], automatic?: boolean): Pick<JournalRecord, 'automatic'> {
  const approved = !!previous && !previous.automatic && stepsHashMatches(previous.stepsHash, steps);
  return automatic && !approved ? { automatic: true } : {};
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
