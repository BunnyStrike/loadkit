import { dirname, join, resolve, sep } from 'node:path';
import type { StepEntry } from '../../shared/types';
import type { AppliedOutput, FileBackup, MachineFacts, PlanResult, PlannedChange } from './types';
import { readZip, ZipRefused, DEFAULT_ZIP_LIMITS, type ZipLimits } from './zip';
import type { ArtifactFetchResponse } from './artifact';

type ArchiveChange = Extract<PlannedChange, { kind: 'archive' }>;

/** Extraction is not execution.
 *
 *  This is the one thing worth stating plainly, because the apply engine's first security
 *  constraint is that it NEVER runs recipe-supplied code, and adding archive support could look
 *  like a step toward doing so. It is not: this fetches a hash-verified archive and writes its
 *  files. No installer runs, nothing is made executable, and `prefix-exec` remains manual.
 *
 *  What it buys: MarkerPatch — the highest-value fix for Dead Space 2 — installs by extracting a
 *  zip next to the game executable and nothing else. Without this it degrades to prose telling a
 *  user to do it by hand, which is exactly where a non-expert gives up. */

export interface ArchiveWriteDeps {
  fetch: (url: string) => Promise<ArtifactFetchResponse>;
  sha256: (b: Buffer) => string;
  writeFile: (p: string, b: Buffer) => void;
  readFileBytes: (p: string) => Buffer | null;
  exists: (p: string) => boolean;
  mkdirSync: (p: string, o: { recursive: boolean }) => void;
  rename: (from: string, to: string) => void;
  limits?: ZipLimits;
}

type ArchiveReadDeps = Pick<ArchiveWriteDeps, 'fetch' | 'sha256' | 'limits'>;

/** Same containment check as artifact.ts's resolveArtifactTarget and config-edit.ts's
 *  resolveInstallDirTarget: catalog data comes from an independently-deployed service and cannot
 *  be trusted to stay inside the install directory on its own. */
function resolveUnder(baseDir: string, relative: string): string | null {
  const base = resolve(baseDir);
  const full = resolve(join(base, relative));
  if (full !== base && !full.startsWith(base + sep)) return null;
  return full;
}

/** Pure. Computes only the destination directory and the change description — no fetch, no fs,
 *  and in particular no knowledge of what is inside the archive, because that requires
 *  downloading it. Same plan/write split as every other kind: a `planned` PlanResult is a promise
 *  to do work, not the work itself.
 *
 *  `artifactDest` names the DIRECTORY to extract into, relative to the install dir. An empty or
 *  "." value means the install dir itself, which is what MarkerPatch wants. */
export function planArchive(step: StepEntry, stepIndex: number, facts: MachineFacts): PlanResult {
  const { artifact, artifactDest } = step;
  if (!artifact) {
    return { status: 'manual', reason: 'archive step is missing its artifact' };
  }
  const relative = artifactDest && artifactDest !== '.' ? artifactDest : '';
  const destDir = resolveUnder(facts.installDir, relative);
  if (destDir === null) {
    return { status: 'refused', reason: `artifactDest "${artifactDest}" escapes the install directory` };
  }
  const change: ArchiveChange = {
    kind: 'archive',
    stepIndex,
    targetPath: destDir,
    artifact,
    summary: `Extract ${artifact.name} into ${relative === '' ? 'the game folder' : relative}`,
  };
  return { status: 'planned', change };
}

function assertHttps(url: string, context: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${context} must be https`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`${context} must be https`);
}

/** Fetch → verify sha256 → validate the WHOLE archive → back up every file about to be
 *  overwritten → write.
 *
 *  ORDERING IS THE SAFETY PROPERTY, and it is the same one artifact.ts established: not one byte
 *  reaches disk until the download's hash matches AND every entry in the archive has been
 *  accepted. A malicious or corrupt archive therefore leaves the filesystem completely untouched
 *  — there is nothing to clean up, because nothing happened.
 *
 *  `onBackup` is called for each file that already exists at a path this extraction will
 *  overwrite, BEFORE that file is written. The caller records these so a failure in a LATER step
 *  can still restore them: the apply engine's all-or-nothing guarantee spans the whole recipe,
 *  and an archive's file list cannot be known ahead of time the way a config-edit's target can.
 *
 *  Files that did NOT exist are reported as `{base64: null}` backups, which revert deletes — that
 *  is how the engine already represents "this file was created by the apply". */
export async function verifiedArchiveFiles(change: ArchiveChange, deps: ArchiveReadDeps): Promise<{ path: string; data: Buffer }[]> {
  const url = change.artifact.hostedUrl ?? change.artifact.originUrl;
  assertHttps(url, 'archive download URL');

  const res = await deps.fetch(url);
  if (!res.ok) throw new Error(`archive download failed (${res.status})`);
  // Checked again after redirects: a same-origin https request can still 30x to an http mirror,
  // and an attacker only needs to control one hop.
  assertHttps(res.url, 'archive download URL (after redirect)');

  const bytes = Buffer.from(await res.arrayBuffer());
  if (deps.sha256(bytes).toLowerCase() !== change.artifact.sha256.toLowerCase()) {
    throw new Error('archive sha256 mismatch');
  }

  let entries;
  try {
    entries = readZip(bytes, deps.limits ?? DEFAULT_ZIP_LIMITS);
  } catch (err) {
    if (err instanceof ZipRefused) throw new Error(`archive refused: ${err.message}`);
    throw err;
  }

  // Resolve every path BEFORE writing any of them.
  //
  // The containment check below is DEFENCE IN DEPTH and is, today, UNREACHABLE: readZip already
  // refuses every name that could fail it, so no archive can get here with an escaping entry.
  // Mutation testing confirmed that — deleting this check turns no test red, and that is stated
  // here rather than left for the next reader to discover and mistake for a covered guard.
  //
  // It stays because the two guards answer different questions — "is this name suspicious"
  // (parser) versus "does this actually resolve inside the destination" (here) — and a defence
  // that exists only in the parser is one refactor of the parser away from being gone. The test
  // that keeps it honest is zip.test.ts's traversal suite: if those refusals were ever loosened,
  // this becomes the thing standing between a crafted archive and the filesystem.
  const files = entries.filter((e) => !e.isDirectory);
  const resolved: { path: string; data: Buffer }[] = [];
  for (const e of files) {
    const full = resolveUnder(change.targetPath, e.name);
    if (full === null) throw new Error(`archive refused: entry "${e.name}" escapes the destination`);
    resolved.push({ path: full, data: e.data });
  }

  // Two entries writing the same path would make the backup below capture the first one's
  // output as if it were the original. Refuse rather than pick a winner.
  const seen = new Set<string>();
  for (const r of resolved) {
    if (seen.has(r.path)) throw new Error(`archive refused: two entries write to "${r.path}"`);
    seen.add(r.path);
  }
  return resolved;
}

/** Read-only archive footprint used by install-state detection. The exact same download, hash,
 * zip limits, traversal guards and duplicate-path guards as extraction run before a manifest is
 * trusted. Callers cache this by artifact SHA so normal status checks stay offline. */
export async function readArchiveManifest(change: ArchiveChange, deps: ArchiveReadDeps): Promise<AppliedOutput[]> {
  const resolved = await verifiedArchiveFiles(change, deps);
  return resolved.map(({ path, data }) => ({ path, size: data.length, sha256: deps.sha256(data) }));
}

export async function writeArchive(
  change: ArchiveChange,
  deps: ArchiveWriteDeps,
  onBackup: (b: FileBackup) => void,
): Promise<string[]> {
  const resolved = await verifiedArchiveFiles(change, deps);

  // Back up everything first, then write. Within this one step that keeps a mid-extraction
  // failure recoverable; across steps, the caller's restore loop uses the same records.
  for (const r of resolved) {
    const existing = deps.exists(r.path) ? deps.readFileBytes(r.path) : null;
    onBackup({ path: r.path, base64: existing ? existing.toString('base64') : null });
  }

  const written: string[] = [];
  for (const r of resolved) {
    deps.mkdirSync(dirname(r.path), { recursive: true });
    // temp+rename so a partially-written file is never visible at the final path — the same
    // atomic publish artifact.ts uses. Never chmod: an extracted game patch is data, not
    // something we make executable.
    const tmp = `${r.path}.tmp`;
    deps.writeFile(tmp, r.data);
    deps.rename(tmp, r.path);
    written.push(r.path);
  }
  return written;
}
