import { assertContained } from './config-edit';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { prepareArtifact } from './artifact';
import { verifiedArchiveFiles } from './archive';
import { automaticMark, hashSteps, readJournal, removeJournal, upsertJournal } from './journal';
import type { ApplyDeps, ApplyResult, PlanRecipeResult } from './index';
import { mergeProfilePatches, profileChanges, profileLayerKey, recipeProfileLayer, type RecipeProfileLayer } from './profile-steps';
import type { FileBackup, JournalRecord, RecipeEntry } from './types';

const recoveryResult = (): ApplyResult => ({ ok: false, recoveryNeeded: true,
  reason: 'This recipe needs manual recovery. Its saved backups have been retained; inspect the installation before making further changes.' });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Prepare every byte before a fresh snapshot and managed commit. The file writes are synchronous,
 * with no event-loop gap; the launch-setting layer is written last through an async store, so the
 * authority is re-checked immediately before that write. This excludes network/account
 * event-loop gaps, not external filesystem writers. The recovery record is
 * conservative saved evidence, not an automatic crash recovery engine. */
export async function applyManagedRecipe(recipe: RecipeEntry, deps: ApplyDeps, plan: () => PlanRecipeResult): Promise<ApplyResult> {
  const authority = deps.authority!;
  const lookup = () => readJournal(deps.journal).find(r => r.recipeId === recipe.id && r.gameKey === deps.gameKey);
  const previous = lookup();
  if (previous?.recovery) return recoveryResult();
  const persist = (record: JournalRecord) => {
    upsertJournal(deps.journal, record);
    if (JSON.stringify(lookup()) !== JSON.stringify(record)) throw new Error('Recipe backups could not be saved and verified.');
  };
  const layerKey = profileLayerKey(deps.gameKey, recipe.id);
  const noProfileStore = 'Launch settings could not be saved for this installation.';
  // The recipe's launch-setting layer as it was before this apply: what a rollback puts back. Read
  // here, in the preparation phase, because everything after `beforeWrite` must not wait on anything.
  let layerBefore: RecipeProfileLayer | undefined;
  let layerRead = false;
  const readLayer = async () => {
    if (!deps.profiles || !deps.installationId) throw new Error(noProfileStore);
    const { profile } = await deps.profiles.peek(deps.installationId);
    const found = profile?.layers.find(l => l.source.kind === 'recipe' && l.source.journalKey === layerKey);
    layerBefore = found ? structuredClone(found) as RecipeProfileLayer : undefined;
    layerRead = true;
  };
  let snapshot: PlanRecipeResult;
  const prepared = new Map<number, { path: string; data: Buffer }[]>();
  try {
    snapshot = plan();
    if (snapshot.refused.length) throw new Error(snapshot.refused.map(r => r.reason).join('; '));
    for (const change of snapshot.planned) {
      if (change.kind === 'artifact') prepared.set(change.stepIndex, [{ path: change.targetPath, data: await prepareArtifact(change, deps) }]);
      else if (change.kind === 'archive') prepared.set(change.stepIndex, await verifiedArchiveFiles(change, deps));
    }
    if (profileChanges(snapshot.planned).length || previous?.profileLayer) await readLayer();
    await authority.beforeWrite(); // Also after archive extraction and verification.
    authority.assertCurrent();
    snapshot = plan(); // Include user config edits made during network preparation.
    if (snapshot.refused.length) throw new Error(snapshot.refused.map(r => r.reason).join('; '));
    if ((profileChanges(snapshot.planned).length || previous?.profileLayer) && !layerRead) throw new Error('The recipe changed while it was being prepared. Try again.');
  } catch (error) { return { ok: false, reason: message(error) }; }
  // One layer per recipe. A recipe that no longer has launch settings (an update dropped them)
  // removes the layer its earlier apply wrote.
  const profileSteps = profileChanges(snapshot.planned);
  const patch = profileSteps.length ? mergeProfilePatches(profileSteps) : null;
  const reconcileLayer = patch !== null || !!previous?.profileLayer;

  const writes = snapshot.planned.flatMap(change => change.kind === 'config-edit'
    ? [{ path: change.targetPath, data: Buffer.from(change.after), config: true, root: change.containmentRoot }]
    : (prepared.get(change.stepIndex) ?? []).map(file => ({ ...file, config: false, root: undefined as string | undefined })));
  const attemptBackups: FileBackup[] = [];
  const temporaryPaths = new Map<string, string>();
  const directoryPaths = new Set<string>();
  let pending: JournalRecord;
  try {
    for (const write of writes) {
      if (!attemptBackups.some(b => b.path === write.path)) {
        const bytes = deps.readFileBytes(write.path);
        if (bytes === null && deps.exists(write.path)) throw new Error('The original recipe target could not be backed up.');
        attemptBackups.push({ path: write.path, base64: bytes?.toString('base64') ?? null });
      }
      if (!write.config) {
        const temp = `${write.path}.loadkit-${randomUUID()}.tmp`;
        if (deps.exists(temp)) throw new Error('Recipe temporary path already exists.');
        temporaryPaths.set(write.path, temp);
        for (let dir = dirname(write.path); dirname(dir) !== dir && !deps.exists(dir); dir = dirname(dir)) directoryPaths.add(dir);
      }
    }
    const backups = previous ? [...previous.backups, ...attemptBackups.filter(b => !previous.backups.some(old => old.path === b.path))] : attemptBackups;
    pending = { recipeId: recipe.id, gameKey: deps.gameKey, stepsHash: hashSteps(recipe.steps), appliedAt: deps.now(), ...automaticMark(previous, recipe.steps, deps.automatic),
      changes: snapshot.planned, backups, ...(reconcileLayer ? { profileLayer: { journalKey: layerKey } } : {}), recovery: { temporaryPaths: [...temporaryPaths.values()], directoryPaths: [...directoryPaths], attemptBackups } };
    authority.assertCurrent();
    persist(pending); // Verify saved originals before any target/directory/temp mutation.
  } catch (error) { return { ok: false, reason: message(error) }; }

  const attempted = new Set<string>();
  const attemptedDirectories = new Set<string>();
  let mutated = false;
  let layerTouched = false;
  const mutate = (operation: () => void, path?: string) => {
    authority.assertCurrent(); mutated = true;
    if (path) attempted.add(path);
    operation();
  };
  try {
    for (const write of writes) {
      if (write.config) mutate(() => { if (write.root) assertContained(write.path, write.root); deps.writeFile(write.path, write.data.toString()); }, write.path);
      else {
        const temp = temporaryPaths.get(write.path)!;
        mutate(() => {
          for (let dir = dirname(write.path); directoryPaths.has(dir); dir = dirname(dir)) attemptedDirectories.add(dir);
          deps.mkdirSync(dirname(write.path), { recursive: true });
        });
        mutate(() => deps.writeFileBytes(temp, write.data), temp);
        mutate(() => deps.rename(temp, write.path), write.path);
      }
    }
    if (reconcileLayer) {
      // Last, so a failure anywhere above never leaves a layer behind; the catch below puts the
      // previous state back if this write is the one that fails.
      authority.assertCurrent(); mutated = true; layerTouched = true;
      if (patch) await deps.profiles!.putRecipeLayer(deps.installationId!, recipeProfileLayer(recipe, layerKey, patch));
      else await deps.profiles!.removeRecipeLayer(deps.installationId!, layerKey);
    }
    const outputs = [...new Set(writes.map(w => w.path))].map(path => {
      const bytes = deps.readFileBytes(path);
      if (!bytes) throw new Error('Recipe output could not be verified.');
      return { path, size: bytes.length, sha256: deps.sha256(bytes) };
    });
    authority.assertCurrent();
    const completed = { ...pending, outputs }; delete completed.recovery;
    if (!patch) delete completed.profileLayer;
    persist(completed);
    return { ok: true, appliedCount: snapshot.planned.length, manualCount: snapshot.manual.length };
  } catch (error) {
    try {
      if (mutated) {
        await (authority.beforeRecovery ?? authority.beforeWrite)();
        authority.assertCurrent();
        if (layerTouched) {
          if (layerBefore) await deps.profiles!.putRecipeLayer(deps.installationId!, layerBefore);
          else await deps.profiles!.removeRecipeLayer(deps.installationId!, layerKey);
          authority.assertCurrent();
        }
        const roots = new Map(writes.flatMap(w => w.root ? [[w.path, w.root] as const] : []));
        for (const backup of attemptBackups.filter(b => attempted.has(b.path))) {
          authority.assertCurrent();
          // The path that just failed its containment check is in `attempted` too: restoring or
          // deleting through a swapped symlink would perform the very write the check refused.
          const root = roots.get(backup.path);
          if (root) { try { assertContained(backup.path, root); } catch { continue; } }
          if (backup.base64 === null) deps.deleteFile(backup.path);
          else deps.writeFileBytes(backup.path, Buffer.from(backup.base64, 'base64'));
        }
        for (const temp of temporaryPaths.values()) if (attempted.has(temp) && deps.exists(temp)) {
          authority.assertCurrent(); deps.deleteFile(temp);
        }
        if (deps.removeDirIfEmpty) for (const dir of [...attemptedDirectories].sort((a, b) => b.length - a.length)) {
          authority.assertCurrent(); deps.removeDirIfEmpty(dir);
        }
      }
      if (previous) persist(previous);
      else {
        removeJournal(deps.journal, recipe.id, deps.gameKey);
        if (lookup()) throw new Error('Recipe recovery state could not be cleared.');
      }
      return { ok: false, reason: message(error) };
    } catch {
      // Stop game writes when authority or cleanup fails; retain original and attempt backups.
      try { persist(pending); } catch { /* Write-ahead originals were verified before mutation. */ }
      return recoveryResult();
    }
  }
}
