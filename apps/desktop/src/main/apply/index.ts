import { applyManagedRecipe } from './managed-apply';
import type { RecipeMutationContext } from './qualified-service';
import { dirname, resolve, sep } from 'node:path';
import { assertContained, configEditPresent, planConfigEdit, writeConfigEdit, type ConfigEditPlanDeps } from './config-edit';
import { planArtifact, writeArtifact, type ArtifactFetchResponse } from './artifact';
import { planArchive, writeArchive } from './archive';
import { automaticMark, hashSteps, stepsHashMatches, readJournal, removeJournal, upsertJournal, type JournalDeps } from './journal';
import { isProfileStep, layerMatchesPatch, mergeProfilePatches, planProfileStep, profileChanges, profileLayerKey, profilePatchProblem, type ProfilePlanSupport } from './profile-steps';
import type { LaunchProfileStore } from '../launch-profile/store';
import type { ArtifactRef } from '../../shared/types';
import type { AppliedOutput, FileBackup, JournalRecord, MachineFacts, PlannedChange, RecipeEntry } from './types';

/** Deps `planRecipe` needs — just the config-edit planner's read surface. `planArtifact` takes
 *  no deps at all (see artifact.ts), so this is the full plan-time surface for both kinds. */
export type PlanRecipeDeps = ConfigEditPlanDeps & {
  /** Present only for a Loadkit-managed installation, the only kind that has a launch profile. Without
   *  it a launch-setting step plans as `manual`, exactly like a step kind the engine does not run. */
  profileSupport?: ProfilePlanSupport;
};

/** Where a recipe's launch-setting layer lives. `installationId` is the store key (the installation
 *  job's id); the layer itself is keyed by profileLayerKey(deps.gameKey, recipe.id). */
export interface ProfileDeps {
  profiles?: Pick<LaunchProfileStore, 'putRecipeLayer' | 'removeRecipeLayer' | 'peek'>;
  installationId?: string;
}

export interface PlanRecipeResult {
  planned: PlannedChange[];
  /** Steps that are fine but whose target the game has not created yet. Not applied, not failed,
   *  and not left to a person: they are planned again on the next call. */
  waiting?: { stepIndex: number; reason: string }[];
  manual: { stepIndex: number; reason: string }[];
  refused: { stepIndex: number; reason: string }[];
}

/** Everything `applyRecipe`/`revertRecipe`/`recipeApplyStatus` need, injected — no disk, network,
 *  or clock access happens except through these. `readFile`/`exists` are the config-edit planner's
 *  string-view read surface; `readFileBytes`/`writeFileBytes`/`deleteFile` are the byte-accurate
 *  backup/restore surface (a config file can be non-UTF8-safe to round-trip as a string, and an
 *  artifact's bytes always are binary) — kept distinct on purpose, mirroring config-edit.ts's own
 *  string writeFile vs. artifact.ts's Buffer writeFile. */
export interface ApplyDeps extends PlanRecipeDeps, ProfileDeps {
  authority?: RecipeMutationContext;
  /** The pre-launch auto-apply: refuse unless every step is executable (see applyRecipe). */
  automatic?: boolean;
  removeDirIfEmpty?: (p: string) => void;
  readFileBytes: (p: string) => Buffer | null;
  writeFileBytes: (p: string, b: Buffer) => void;
  /** MUST be idempotent on a missing file (a no-op, not a throw) — restore-after-failure can call
   *  this for a `base64:null` backup whose write never actually happened (the writer that threw
   *  was an EARLIER step than the one that created this path), and Task 5's real fs-backed
   *  implementation will need `rmSync(p, {force:true})` or an `existsSync` guard to match. */
  deleteFile: (p: string) => void;
  writeFile: (p: string, s: string) => void;
  fetch: (url: string) => Promise<ArtifactFetchResponse>;
  /** Signed-catalog mode: the only download path; `fetch` must not be reachable. */
  downloadVerified?: (artifact: ArtifactRef) => Promise<Buffer>;
  sha256: (b: Buffer) => string;
  mkdirSync: (p: string, o: { recursive: boolean }) => void;
  rename: (from: string, to: string) => void;
  journal: JournalDeps;
  gameKey: string;
  /** Injected clock — `new Date()`/`Date.now()` are unavailable in this env for some tooling, and
   *  a deterministic clock is what makes `appliedAt` assertable in a test in the first place. */
  now: () => string;
}

export type ApplyResult =
  | { ok: true; appliedCount: number; manualCount: number; waitingReason?: string }
  | { ok: false; reason: string; recoveryNeeded?: boolean };

export interface RevertDeps extends Pick<ProfileDeps, 'installationId'> {
  profiles?: Pick<LaunchProfileStore, 'removeRecipeLayer'>;
  gameKey: string;
  writeFileBytes: (p: string, b: Buffer) => void;
  /** Same idempotent-on-missing contract as `ApplyDeps.deleteFile` — see its doc comment. */
  deleteFile: (p: string) => void;
  /** Remove a directory ONLY if it is empty; a no-op otherwise and when it does not exist. Used
   *  to clean up directories an `archive` apply created (see pruneEmptyDirs). Never recursive —
   *  the caller decides, one level at a time, so a directory that still holds anything survives. */
  removeDirIfEmpty?: (p: string) => void;
  journal: JournalDeps;
}

export interface StatusDeps extends PlanRecipeDeps, Pick<ProfileDeps, 'installationId'> {
  profiles?: Pick<LaunchProfileStore, 'peek'>;
  gameKey: string;
  journal: JournalDeps;
  facts: MachineFacts;
  readFileBytes: (p: string) => Buffer | null;
  sha256: (b: Buffer) => string;
  /** A verified archive manifest from the LOCAL cache. Null when none is cached or it could not be
   *  read safely. Must never download: status runs on every Play press (see recipeApplyStatus). */
  archiveManifest: (change: Extract<PlannedChange, { kind: 'archive' }>) => Promise<AppliedOutput[] | null>;
}

export type RecipeInstallState = 'installed' | 'partial' | 'not-installed' | 'unknown' | 'waiting-first-launch' | 'finishing';
export interface RecipeApplyStatus {
  applied: boolean;
  canRevert: boolean;
  installState: RecipeInstallState;
  removedSinceApplied: boolean;
  updatedUpstream: boolean;
  /** Every step is executable by the engine on this disk right now: no manual, no refused step. */
  automatable: boolean;
  /** Applied before, with the SAME steps, and a step that was waiting on the game's first launch can
   *  now be planned. Always reported together with `installState: 'finishing'`. */
  resumable?: boolean;
  /** No person ever applied these steps, Loadkit did: only a trust level may finish them. */
  startedAutomatically?: boolean;
}

/** Pure dispatch: no write of any kind happens here (both planConfigEdit and planArtifact are
 *  pure planners — see their own files). A step `kind` outside Slice 1's fixed vocabulary is not
 *  an error: it is exactly what "presented as manual, never an error" (plan's Global Constraints)
 *  means at the dispatch layer.
 *
 *  CHAINING: two config-edit steps can target the same file (e.g. a recipe setting both VSync
 *  and Fullscreen in the same options.ini). Each is planned independently against the CURRENT
 *  planned state of its target — an `overlay` of "content as of the last planned change to this
 *  path" — not against stale on-disk bytes. Without this, both steps would plan their `after`
 *  from the same original content and the second step's write would silently clobber the
 *  first's edit (both keys never coexist even though `applyRecipe` reports success). The overlay
 *  only affects `readFile`/`exists` as seen by `planConfigEdit`; `planArtifact` never reads files
 *  so it's untouched. */
export function planRecipe(recipe: RecipeEntry, facts: MachineFacts, deps: PlanRecipeDeps): PlanRecipeResult {
  const planned: PlannedChange[] = [];
  const manual: { stepIndex: number; reason: string }[] = [];
  const refused: { stepIndex: number; reason: string }[] = [];
  const waiting: { stepIndex: number; reason: string }[] = [];

  const overlay = new Map<string, string>();
  const overlayDeps: PlanRecipeDeps = {
    readFile: (p) => (overlay.has(p) ? (overlay.get(p) as string) : deps.readFile(p)),
    exists: (p) => overlay.has(p) || deps.exists(p),
  };

  recipe.steps.forEach((step, stepIndex) => {
    const result =
      step.kind === 'config-edit'
        ? planConfigEdit(step, stepIndex, facts, overlayDeps)
        : step.kind === 'artifact'
          ? planArtifact(step, stepIndex, facts)
          : step.kind === 'archive'
            ? planArchive(step, stepIndex, facts)
            : isProfileStep(step)
              ? planProfileStep(step, stepIndex, deps.profileSupport)
                : { status: 'manual' as const, reason: `step kind "${step.kind}" is not automated in v1 — apply it manually` };

    if (result.status === 'planned') {
      planned.push(result.change);
      if (result.change.kind === 'config-edit') overlay.set(result.change.targetPath, result.change.after);
    } else if (result.status === 'waiting') {
      waiting.push({ stepIndex, reason: result.reason });
    } else if (result.status === 'manual') {
      manual.push({ stepIndex, reason: result.reason });
    } else {
      refused.push({ stepIndex, reason: result.reason });
    }
  });

  // The profile steps become ONE layer, so what is validated is the merged result (list-size limits
  // apply to the layer, not to a single step).
  const problem = profilePatchProblem(mergeProfilePatches(profileChanges(planned)));
  if (problem) {
    const first = profileChanges(planned)[0];
    const kept = planned.filter((change) => change.kind !== 'profile');
    planned.length = 0;
    planned.push(...kept);
    refused.push({ stepIndex: first.stepIndex, reason: problem });
  }

  return { planned, waiting, manual, refused };
}

/** The containment root of every prefix file a record changed, by path. */
function containmentRoots(changes: PlannedChange[]): Map<string, string> {
  return new Map(changes.flatMap((c) => c.kind === 'config-edit' && c.containmentRoot ? [[c.targetPath, c.containmentRoot] as const] : []));
}

function restoreBackup(backup: FileBackup, deps: Pick<ApplyDeps, 'writeFileBytes' | 'deleteFile'>): void {
  if (backup.base64 === null) {
    deps.deleteFile(backup.path);
  } else {
    deps.writeFileBytes(backup.path, Buffer.from(backup.base64, 'base64'));
  }
}

/** Plan → back up every planned change's target → write every planned change → journal.
 *  ATOMICITY is the point of this function: backups are taken for ALL planned targets BEFORE any
 *  write happens, so if any writer throws partway through, every backup (including ones whose
 *  write already succeeded) gets restored — the recipe ends either fully applied or not applied
 *  at all, never half-applied. A `refused` step aborts before any backup/write happens at all
 *  (we can't safely proceed when even one target is unresolvable). */
export async function applyRecipe(recipe: RecipeEntry, facts: MachineFacts, deps: ApplyDeps): Promise<ApplyResult> {
  // An automatic apply runs with nobody watching, so a step left to a person is a refusal, not a
  // checklist item: writing the rest and reporting success would leave the recipe half-done with
  // nothing prompting for the remainder. Both apply paths already abort on any refused step, and
  // the managed path replans after downloading, so this also catches a config the game rewrote
  // into an uneditable shape mid-download.
  const plan = (): PlanRecipeResult => {
    const result = planRecipe(recipe, facts, deps);
    if (!deps.automatic || result.manual.length === 0) return result;
    return { ...result, refused: [...result.refused, ...result.manual.map((m) => ({
      stepIndex: m.stepIndex, reason: `needs a person, so it cannot apply automatically (${m.reason})` }))] };
  };
  // Nothing to write yet, only steps waiting on the game's first launch: that is neither a failure
  // nor an apply, so no journal record is made and the next launch plans the recipe again.
  const first = plan();
  if (first.planned.length === 0 && first.refused.length === 0 && (first.waiting?.length ?? 0) > 0)
    return { ok: true, appliedCount: 0, manualCount: first.manual.length, waitingReason: first.waiting![0].reason };
  if (deps.authority) return applyManagedRecipe(recipe, deps, plan);
  const { planned, manual, refused } = plan();

  // Launch settings live in the installation's profile, which only the managed path keeps in step
  // with the journal. Planning already leaves them manual without managed support; this is the
  // backstop for a caller that wires `profileSupport` without `authority`.
  if (planned.some((change) => change.kind === 'profile'))
    return { ok: false, reason: 'Launch settings can only be changed on a Loadkit-managed installation.' };

  if (refused.length > 0) {
    return {
      ok: false,
      reason: refused.map((r) => `step ${r.stepIndex}: ${r.reason}`).join('; '),
    };
  }

  // Unique target paths, first-seen order — two planned changes could in principle target the
  // same file, and it must be backed up only once (a second backup would just capture the
  // first change's own output, not the true original).
  //
  // `archive` is excluded here and backs up through the callback below instead: its targetPath is
  // a DIRECTORY, and the files it will write are unknowable until the archive has been
  // downloaded and verified. Backing up a directory path would record nothing useful and would
  // make revert try to restore a directory as a file.
  const backups: FileBackup[] = [];
  const recordBackup = (b: FileBackup) => {
    // First-seen wins, for the same reason as the dedupe above: a second backup of a path an
    // earlier change already wrote would capture that change's OUTPUT as if it were the original.
    if (!backups.some((existing) => existing.path === b.path)) backups.push(b);
  };
  for (const path of new Set(planned.flatMap((c) => c.kind === 'config-edit' || c.kind === 'artifact' ? [c.targetPath] : []))) {
    const bytes = deps.exists(path) ? deps.readFileBytes(path) : null;
    recordBackup({ path, base64: bytes ? bytes.toString('base64') : null });
  }

  const outputPaths: string[] = [];
  try {
    for (const change of planned) {
      if (change.kind === 'config-edit') {
        writeConfigEdit(change, { writeFile: deps.writeFile });
        outputPaths.push(change.targetPath);
      } else if (change.kind === 'archive') {
        // Backups arrive through `recordBackup` as the extraction discovers them, each one
        // BEFORE the file it protects is written — so a failure here, or in any LATER step,
        // still restores everything this extraction touched. That is what preserves the
        // all-or-nothing guarantee across a step whose footprint is not known in advance.
        outputPaths.push(...await writeArchive(change, {
          fetch: deps.fetch,
          downloadVerified: deps.downloadVerified,
          sha256: deps.sha256,
          writeFile: deps.writeFileBytes,
          readFileBytes: deps.readFileBytes,
          exists: deps.exists,
          mkdirSync: deps.mkdirSync,
          rename: deps.rename,
        }, recordBackup));
      } else if (change.kind === 'artifact') {
        await writeArtifact(change, {
          fetch: deps.fetch,
          downloadVerified: deps.downloadVerified,
          sha256: deps.sha256,
          writeFile: deps.writeFileBytes,
          mkdirSync: deps.mkdirSync,
          rename: deps.rename,
        });
        outputPaths.push(change.targetPath);
      }
    }
  } catch (err) {
    const roots = containmentRoots(planned);
    for (const backup of backups) {
      // Best effort: a path that no longer verifies is left alone rather than written through.
      const root = roots.get(backup.path);
      if (root) { try { assertContained(backup.path, root); } catch { continue; } }
      restoreBackup(backup, deps);
    }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  const outputs: AppliedOutput[] = [...new Set(outputPaths)].flatMap((path) => {
    const bytes = deps.readFileBytes(path);
    return bytes ? [{ path, size: bytes.length, sha256: deps.sha256(bytes) }] : [];
  });
  const previous = readJournal(deps.journal).find((r) => r.recipeId === recipe.id && r.gameKey === deps.gameKey);
  const originalBackups = previous
    ? [...previous.backups, ...backups.filter((backup) => !previous.backups.some((old) => old.path === backup.path))]
    : backups;
  upsertJournal(deps.journal, {
    recipeId: recipe.id,
    gameKey: deps.gameKey,
    stepsHash: hashSteps(recipe.steps),
    appliedAt: deps.now(),
    ...automaticMark(previous, recipe.steps, deps.automatic),
    changes: planned,
    // Re-applying after Steam Verify must not replace the original undo point with the already
    // restored/partly-restored state. The first successful apply owns the reversible backup.
    backups: originalBackups,
    outputs,
  });

  return { ok: true, appliedCount: planned.length, manualCount: manual.length };
}

/** Directories an `archive` apply created, removed once revert has emptied them.
 *
 *  Revert restores file CONTENT perfectly but used to leave the directory tree behind: measured on
 *  the Steam Machine 2026-09-08, reverting Dead Space 2's MarkerPatch left `achievements/img` and
 *  `achievements/txt` as empty directories in the game folder. Byte-identical for every file, but
 *  repeated apply/revert cycles slowly litter someone's install.
 *
 *  Deliberately conservative. It only walks up from files the apply itself CREATED (a backup with
 *  `base64 === null` — the file did not exist before), only removes a directory that is now empty,
 *  and stops the moment one is not, or when it reaches `stopAt` (the archive's own target, i.e.
 *  the install directory), which is never removed. A directory that existed before the apply and
 *  is empty for its own reasons is only reachable if the apply put a file in it, in which case
 *  emptying it restores exactly what was there. */
export function pruneEmptyDirs(
  createdPaths: readonly string[],
  stopAt: readonly string[],
  removeDirIfEmpty: (p: string) => void,
): void {
  const bounds = stopAt.map((p) => resolve(p));
  const isBoundOrOutside = (dir: string): boolean =>
    bounds.some((b) => dir === b || !dir.startsWith(b + sep));
  // Deepest first, so a child directory is emptied before its parent is considered.
  const dirs = [...new Set(createdPaths.map((p) => resolve(dirname(p))))].sort((a, b) => b.length - a.length);
  for (const start of dirs) {
    let dir = start;
    // `bounds` is empty only when the record carried no archive change; then prune nothing rather
    // than walk up an unbounded tree.
    while (bounds.length > 0 && !isBoundOrOutside(dir)) {
      removeDirIfEmpty(dir);
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
}

/** Whether Loadkit wrote this recipe's files here, finished or not: a record that needs recovery counts too. */
export function hasJournalRecord(journal: JournalDeps, recipeId: string, gameKey: string): boolean {
  return readJournal(journal).some((r) => r.recipeId === recipeId && r.gameKey === gameKey);
}

/** Whether `revertRecipe` has an undo point to restore: a completed record (not a managed apply
 *  still holding recovery state, which revert refuses). Read from the journal alone, so it stays
 *  true when the game updates and the recipe no longer qualifies. */
export function hasRevertRecord(journal: JournalDeps, recipeId: string, gameKey: string): boolean {
  const record = readJournal(journal).find((r) => r.recipeId === recipeId && r.gameKey === gameKey);
  return !!record && !record.recovery;
}

/** No record for `recipeId` → nothing to revert → `{ok:false}` (a no-op success would hide the
 *  caller asking to revert something that was never applied, e.g. after the journal was cleared
 *  out from under it). */
export async function revertRecipe(recipeId: string, deps: RevertDeps): Promise<{ ok: boolean }> {
  const record = readJournal(deps.journal).find((r) => r.recipeId === recipeId && r.gameKey === deps.gameKey);
  if (!record || record.recovery) return { ok: false };

  // The launch-setting layer goes first. It is the one step that can fail without having changed
  // anything on disk, so a failure leaves the whole recipe applied and revertible; removing it is
  // idempotent, so a retry after a later failure is safe.
  // No store or installation id means the installation (and its profile) is gone: the layer is
  // already gone with it, so the file revert still completes rather than failing forever.
  if (record.profileLayer && deps.profiles && deps.installationId) {
    try { await deps.profiles.removeRecipeLayer(deps.installationId, record.profileLayer.journalKey); }
    catch { return { ok: false }; }
  }
  // A prefix file must still resolve inside its prefix: check them all before restoring any, so a
  // swapped directory refuses the revert instead of redirecting the write.
  const roots = containmentRoots(record.changes);
  try { for (const backup of record.backups) { const root = roots.get(backup.path); if (root) assertContained(backup.path, root); } }
  catch { return { ok: false }; }
  for (const backup of record.backups) restoreBackup(backup, deps);
  // Then the directories those files lived in, innermost first, bounded by the archive's target.
  if (deps.removeDirIfEmpty) {
    const created = record.backups.filter((b) => b.base64 === null).map((b) => b.path);
    const archiveTargets = record.changes.flatMap((c) => c.kind === 'archive' ? [c.targetPath] : []);
    pruneEmptyDirs(created, archiveTargets, deps.removeDirIfEmpty);
  }
  removeJournal(deps.journal, recipeId, deps.gameKey);
  return { ok: true };
}

/** Paths a config-edit or artifact step owns. Both apply paths record every written file as an
 *  output, so an archive's recorded footprint can include a config file a later step edited. The
 *  game rewrites its own config, so that file's hash says nothing about the archive: archive state
 *  comes only from the files the archive itself wrote, and the edit is judged by its own check. */
function nonArchivePaths(changes: PlannedChange[]): Set<string> {
  return new Set(changes.flatMap((change) => change.kind === 'config-edit' || change.kind === 'artifact' ? [resolve(change.targetPath)] : []));
}

function outputsUnder(outputs: AppliedOutput[] | undefined, targetDir: string, exclude: Set<string>): AppliedOutput[] {
  const target = resolve(targetDir);
  return (outputs ?? []).filter((output) => {
    const path = resolve(output.path);
    return (path === target || path.startsWith(target + sep)) && !exclude.has(path);
  });
}

/** The files each archive in an applied record wrote, as recorded right after the apply. Main
 *  caches these by artifact SHA so status can judge the archive from disk after a revert or a lost
 *  journal without downloading it. */
export function archiveFootprints(record: JournalRecord): { change: Extract<PlannedChange, { kind: 'archive' }>; outputs: AppliedOutput[] }[] {
  const exclude = nonArchivePaths(record.changes);
  return record.changes
    .filter((change): change is Extract<PlannedChange, { kind: 'archive' }> => change.kind === 'archive')
    .map((change) => ({ change, outputs: outputsUnder(record.outputs, change.targetPath, exclude) }))
    .filter((footprint) => footprint.outputs.length > 0);
}

/** `updatedUpstream` compares ONLY `stepsHash` (see hashSteps — steps are the sole source of
 *  truth), so a recipe's prose (introText/caveatsText/problem/...) can change freely without ever
 *  flipping this flag; only a step's own action fields do. */
export async function recipeApplyStatus(recipe: RecipeEntry, deps: StatusDeps): Promise<RecipeApplyStatus> {
  const record = readJournal(deps.journal).find((r) => r.recipeId === recipe.id && r.gameKey === deps.gameKey);
  if (record?.recovery) return { applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false };
  const updatedUpstream = !!record && !stepsHashMatches(record.stepsHash, recipe.steps);
  const { planned, waiting = [], manual, refused } = planRecipe(recipe, deps.facts, deps);
  const started = record?.automatic ? { startedAutomatically: true } : {};
  const automatable = planned.length > 0 && manual.length === 0 && refused.length === 0;
  if (planned.length === 0 && waiting.length > 0 && manual.length === 0 && refused.length === 0) {
    // Everything left is waiting on the game's first launch; nothing is wrong and nothing to do yet.
    return { applied: false, canRevert: !!record, installState: 'waiting-first-launch', removedSinceApplied: false, updatedUpstream, automatable: false, ...started };
  }
  if (refused.length > 0 || planned.length === 0) {
    return { applied: false, canRevert: !!record, installState: 'unknown', removedSinceApplied: false, updatedUpstream, automatable };
  }

  const fileStepPaths = nonArchivePaths([...planned, ...(record?.changes ?? [])]);
  const checks: boolean[] = [];
  let unknown = false;
  for (const change of planned) {
    if (change.kind === 'config-edit') {
      checks.push(configEditPresent(recipe.steps[change.stepIndex], deps.readFile(change.targetPath)));
    } else if (change.kind === 'artifact') {
      const bytes = deps.readFileBytes(change.targetPath);
      checks.push(!!bytes && deps.sha256(bytes).toLowerCase() === change.artifact.sha256.toLowerCase());
    } else if (change.kind === 'archive') {
      const recorded = !updatedUpstream ? outputsUnder(record?.outputs, change.targetPath, fileStepPaths) : [];
      // `archiveManifest` is a local cache read. Status runs for every recipe on every Play press,
      // so it NEVER downloads: an archive's footprint comes from the journal or that cache only.
      const manifest = (recorded.length ? recorded : await deps.archiveManifest(change))
        ?.filter((output) => !fileStepPaths.has(resolve(output.path)));
      if (!manifest || manifest.length === 0) {
        // No footprint without downloading. With no journal record Loadkit has never installed this
        // recipe here, so it is not installed by Loadkit: that lets the first automatic apply run,
        // and apply backs up anything it overwrites, so even a hand-installed copy stays revertible.
        // With a record (an archive that changed upstream, or a journal from before outputs were
        // recorded) there is no honest answer, so unknown.
        if (record) unknown = true; else checks.push(false);
        continue;
      }
      for (const output of manifest) {
        const bytes = deps.readFileBytes(output.path);
        checks.push(!!bytes && bytes.length === output.size &&
          deps.sha256(bytes).toLowerCase() === output.sha256.toLowerCase());
      }
    }
  }

  const profilePatch = profileChanges(planned).length ? mergeProfilePatches(profileChanges(planned)) : null;
  if (profilePatch) {
    // Present iff the store holds this recipe's layer and it says what the current steps say. A
    // store that cannot be read is not evidence of absence, so that is `unknown`, not `not installed`.
    try {
      if (!deps.profiles || !deps.installationId) throw new Error('no profile store');
      const { profile } = await deps.profiles.peek(deps.installationId);
      const key = profileLayerKey(deps.gameKey, recipe.id);
      const layer = profile?.layers.find((l) => l.source.kind === 'recipe' && l.source.journalKey === key);
      checks.push(!!layer && layerMatchesPatch(layer, profilePatch));
    } catch { unknown = true; }
  }

  // `filesState` is what the engine-executable steps left on disk; "removed since applied" is judged
  // from that alone. The recipe as a whole is never `installed` while a step still needs a person:
  // Loadkit cannot see whether that step was done, and reading "Installed" would stop it prompting.
  let filesState: RecipeInstallState;
  if (checks.length === 0) filesState = 'unknown';
  else if (!unknown && checks.every(Boolean)) filesState = 'installed';
  else if (!unknown && checks.every((v) => !v)) filesState = 'not-installed';
  else filesState = 'partial';
  // Everything that can be done is done, and the rest is only waiting on the game's first launch.
  const baseState: RecipeInstallState = filesState === 'installed' && manual.length > 0 ? 'partial'
    : filesState === 'installed' && waiting.length > 0 ? 'waiting-first-launch' : filesState;
  // A step that was waiting when the recipe was applied has since become plannable. The steps hash
  // must be unchanged (`!updatedUpstream`): an updated recipe is something the user has not seen,
  // so it shows the normal update UI instead of finishing by itself. This is a distinct state, not
  // "removed since applied": nothing was removed, the game simply created its settings.
  const resumable = baseState === 'partial' && !!record && !updatedUpstream &&
    planned.some((change) => !record.changes.some((done) => done.stepIndex === change.stepIndex));
  const installState: RecipeInstallState = resumable ? 'finishing' : baseState;
  const removedSinceApplied = !!record && !resumable && (filesState === 'not-installed' || filesState === 'partial');
  return { applied: installState === 'installed', canRevert: !!record, installState, removedSinceApplied, updatedUpstream, automatable, ...(resumable ? { resumable } : {}), ...started };
}
