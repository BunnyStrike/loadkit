import type { ProfileLayer } from '../../shared/launch-profile';
import type { ArtifactRef, RecipeEntry, StepEntry } from '../../shared/types';

// Re-exported for convenience — every apply-engine module (planners, writers, core, IPC) needs
// these wire types alongside the apply-engine's own. StepEntry/RecipeEntry themselves are NOT
// redeclared here (see shared/types.ts's own comment about StepEntry.kind not being a literal
// union) — this file only adds the apply-engine's own vocabulary on top.
export type { RecipeEntry, StepEntry };

/** One concrete, already-computed change the apply engine can write. `stepIndex` ties it back
 *  to the RecipeEntry.steps entry that produced it (for journal display / manual-checklist
 *  correlation). Discriminated on `kind` so a writer can switch exhaustively — Slice 1 supports
 *  exactly these two kinds; every other StepEntry.kind renders as `PlanResult.status === 'manual'`
 *  (see PlanResult below), never a silently-dropped third PlannedChange variant. */
export type PlannedChange =
  | {
      kind: 'config-edit';
      stepIndex: number;
      targetPath: string;
      before: string | null;
      after: string;
      summary: string;
      /** Set for a file inside the Wine prefix: the canonical directory the file must stay inside.
       *  The game (and Wine) can swap a directory for a symlink at any time, so the write and the
       *  revert re-verify against this immediately before touching the file. */
      containmentRoot?: string;
    }
  | {
      kind: 'artifact';
      stepIndex: number;
      targetPath: string;
      artifact: ArtifactRef;
      summary: string;
    }
  | {
      /** A hash-verified archive extracted into a directory. `targetPath` is the DESTINATION
       *  DIRECTORY, not a file — unlike every other kind, one change writes many paths, and
       *  which paths cannot be known until the archive is downloaded. That is why writeArchive
       *  reports its backups through a callback instead of the caller pre-computing them.
       *  Extraction is not execution: see archive.ts. */
      kind: 'archive';
      stepIndex: number;
      targetPath: string;
      artifact: ArtifactRef;
      summary: string;
    }
  | {
      /** A launch setting for the installation (env, argument or runner), written to its launch
       *  profile rather than to a file. A recipe's profile changes together form ONE recipe layer;
       *  the layer is applied and rolled back with the recipe's file changes. */
      kind: 'profile';
      stepIndex: number;
      layerPatch: Omit<ProfileLayer, 'source'>;
      summary: string;
    };

/** The pre-change bytes of one file the apply engine is about to overwrite, captured so
 *  `revertRecipe` can restore it exactly. `base64: null` means the file did not exist before
 *  the apply — revert must DELETE it, not write an empty file back. */
export interface FileBackup {
  path: string;
  base64: string | null;
}

/** Expected bytes left by a successful apply. Unlike a backup, this describes the post-apply
 * disk state and is safe to discard/rebuild. It lets status detect Steam Verify, a manual file
 * deletion, or a half-restored archive without treating the journal as proof. */
export interface AppliedOutput {
  path: string;
  size: number;
  sha256: string;
}

/** One applied recipe, persisted to `userData/loadkit/apply-journal.json`. `stepsHash` is the
 *  upstream-update detector — see hashSteps in journal.ts: STEPS ARE THE SOLE SOURCE OF TRUTH,
 *  so a recipe whose prose changed (but not its steps) must NOT look "updated" here. */
export interface JournalRecord {
  recipeId: string;
  gameKey: string;
  stepsHash: string;
  appliedAt: string;
  /** These steps were first applied with nobody pressing Apply, on the strength of the recipe's trust level. Absent once
   *  a person applied the same steps. Without that level the rest of such a recipe waits for a person. */
  automatic?: true;
  changes: PlannedChange[];
  backups: FileBackup[];
  /** Optional for journals written before disk-state tracking shipped. */
  outputs?: AppliedOutput[];
  /** The recipe layer this apply put in the installation's launch profile (its journalKey in the
   *  profile store), so revert and recovery know to remove it. Absent when the recipe has none. */
  profileLayer?: { journalKey: string };
  /** Managed write-ahead record. Never automatically apply/revert while this is present. */
  recovery?: { temporaryPaths: string[]; directoryPaths: string[]; attemptBackups: FileBackup[] };
}

/** Facts about the local install the planners need, resolved by the CALLER from the
 *  LibraryGame the user is looking at (the apply engine itself never scans disk for this). */
export interface MachineFacts {
  installDir: string;
  /** The OS Downloads folder, for an `artifactDest` written as `<downloads>/<file>` — the
   *  catalog's way of saying "this belongs OUTSIDE the game folder" (a patcher archive the user
   *  extracts and runs themselves). Optional so a caller without one still plans; such a step
   *  then falls back to `manual` rather than landing in a literal `<downloads>` directory inside
   *  the game — which is exactly what 0.1.29 did on the Steam Machine on 2026-09-07. */
  downloadsDir?: string;
  /** The Windows user directory inside the install's Wine prefix (`<prefix>/drive_c/users/steamuser`).
   *  Provided by the caller for Loadkit-managed installs only; without it a `prefix-userprofile`
   *  config edit plans as manual. */
  prefixUserDir?: string;
}

/** The result of planning ONE step. `manual` covers both "this step kind is out of scope for
 *  Slice 1" and "this step kind is in scope but its target is out of scope" (e.g. an
 *  unsupported configPathRoot) — either way it renders as the existing manual checklist, never
 *  a crash. `refused` is reserved for a planned-but-unsafe result (e.g. a path-traversal
 *  target) — the caller must NOT proceed with a partial apply when any step is refused. */
export type PlanResult<C extends PlannedChange = PlannedChange> =
  | { status: 'planned'; change: C }
  | { status: 'manual'; reason: string }
  /** The step is fine but its target does not exist yet (a game writes its settings on first run).
   *  Not applied, not failed, not a person's job: it is planned again next time. */
  | { status: 'waiting'; reason: string }
  | { status: 'refused'; reason: string };
