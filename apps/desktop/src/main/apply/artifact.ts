import { dirname, join, resolve, sep } from 'node:path';
import type { ArtifactRef, StepEntry } from '../../shared/types';
import type { MachineFacts, PlanResult, PlannedChange } from './types';

type ArtifactChange = Extract<PlannedChange, { kind: 'artifact' }>;

/** Minimal surface writeArtifact needs from a fetch response — matches what both `fetch()` and
 *  Electron's `net.fetch()` return for the fields we actually use. `url` is the RESPONSE's final
 *  URL (post-redirect) — see appimage.ts:80's identical after-redirect check for why that matters:
 *  a same-origin https request can still 30x to an http mirror, and a MITM only needs to control
 *  one hop in the chain. */
export interface ArtifactFetchResponse {
  ok: boolean;
  status: number;
  url: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ArtifactWriteDeps {
  fetch: (url: string) => Promise<ArtifactFetchResponse>;
  sha256: (b: Buffer) => string;
  writeFile: (p: string, b: Buffer) => void;
  mkdirSync: (p: string, o: { recursive: boolean }) => void;
  // Not in the task brief's literal deps list, but required for genuine atomicity: writeFile
  // alone can't publish "old file or fully-new file, never a partial write" the way appimage.ts's
  // injected `rename` does (see commitAppImageDownload's comment on why streaming straight into
  // the final path was the bug it fixed). Injected — same reason appimage.ts injects it — so a
  // test can assert temp+rename without touching a real filesystem.
  rename: (from: string, to: string) => void;
  /** When set (signed-catalog mode) this is the ONLY way bytes arrive: `fetch` is never called, the
   *  artifact must carry its signed pin, and the bytes are checked against the signed sha256 (and
   *  byteLength, capped) before they are returned. See apply/signed-download.ts. */
  downloadVerified?: (artifact: ArtifactRef) => Promise<Buffer>;
}

/** The one placeholder `artifactDest` understands. `<downloads>/x.zip` means the OS Downloads
 *  folder, not a folder named `<downloads>` inside the game — the catalog uses it for archives the
 *  user is told to extract OUTSIDE the game folder (see the field's description in
 *  loadkit-catalog's Recipes collection). Anything else is relative to the install dir. */
export const DOWNLOADS_TOKEN = '<downloads>/';

/** Resolve `artifactDest` under `base` and guard against it escaping that directory — mirrors
 *  installer/appimage.ts's appImagePath containment check (resolve + startsWith(base+sep)), same
 *  reasoning as config-edit.ts's resolveInstallDirTarget: artifactDest is catalog data (from an
 *  independently-deployed service), not something we can trust to stay inside the directory on
 *  its own. The guard applies to the Downloads folder exactly as it does to the game folder. */
function resolveUnder(baseDir: string, relative: string): string | null {
  const base = resolve(baseDir);
  const full = resolve(join(base, relative));
  if (full !== base + sep + relative && !full.startsWith(base + sep)) return null;
  return full;
}

type TargetResolution =
  | { kind: 'resolved'; targetPath: string }
  | { kind: 'no-downloads-dir' }
  | { kind: 'escapes' };

function resolveArtifactTarget(facts: MachineFacts, artifactDest: string): TargetResolution {
  if (artifactDest.startsWith(DOWNLOADS_TOKEN)) {
    if (!facts.downloadsDir) return { kind: 'no-downloads-dir' };
    const rest = artifactDest.slice(DOWNLOADS_TOKEN.length);
    const targetPath = resolveUnder(facts.downloadsDir, rest);
    return targetPath === null ? { kind: 'escapes' } : { kind: 'resolved', targetPath };
  }
  const targetPath = resolveUnder(facts.installDir, artifactDest);
  return targetPath === null ? { kind: 'escapes' } : { kind: 'resolved', targetPath };
}

/** Pure: takes no deps at all, does no fetch/fs — computes only the target path and the change
 *  description. The actual download + sha256 verification happens in writeArtifact, never here
 *  (mirrors config-edit's planConfigEdit/writeConfigEdit split: a 'planned' PlanResult is a
 *  promise to do work, not the work itself, so a caller can preview every planned change — "will
 *  download X to Y" — before anything touches the network or disk). */
export function planArtifact(step: StepEntry, stepIndex: number, facts: MachineFacts): PlanResult {
  const { artifact, artifactDest } = step;
  if (!artifact || !artifactDest) {
    return { status: 'manual', reason: 'artifact step is missing artifact/artifactDest' };
  }
  const resolved = resolveArtifactTarget(facts, artifactDest);
  if (resolved.kind === 'escapes') {
    return { status: 'refused', reason: `artifactDest "${artifactDest}" escapes its base directory` };
  }
  if (resolved.kind === 'no-downloads-dir') {
    // `manual`, not `refused`: a missing Downloads folder is a caller limitation, not an unsafe
    // path, and refusing would abort every OTHER step of the recipe with it.
    return { status: 'manual', reason: `artifactDest "${artifactDest}" needs a Downloads folder and none is known` };
  }
  const { targetPath } = resolved;
  const change: ArtifactChange = {
    kind: 'artifact',
    stepIndex,
    targetPath,
    artifact,
    summary: `Download ${artifact.name} to ${artifactDest}`,
  };
  return { status: 'planned', change };
}

function tempPathFor(path: string): string {
  return `${path}.tmp`;
}

// Same https-or-throw guard as appimage.ts:66-74/80-85, applied twice: once to the URL we're
// about to request, once to the response's final URL after any redirect. A malformed URL fails
// `new URL()` and is treated the same as an explicit non-https scheme — either way we refuse to
// fetch, or to trust bytes already fetched from it.
function assertHttps(url: string, context: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${context} must be https`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${context} must be https`);
  }
}

/** Downloads change.artifact (hostedUrl if present, else originUrl), verifies its sha256 BEFORE
 *  writing anything to disk, then publishes atomically via temp+rename — mirrors
 *  installer/appimage.ts's commitAppImageDownload: same https-including-after-redirect guard,
 *  same verify-before-write ordering (a failed/mismatched download never touches targetPath, only
 *  the disposable `.tmp` file is ever at risk), same atomic rename to publish. Unlike an
 *  AppImage, an artifact dropped into a game's install dir is not expected to be independently
 *  executable, so this never chmods it. */
export async function prepareArtifact(change: ArtifactChange, deps: Pick<ArtifactWriteDeps, 'fetch' | 'sha256' | 'downloadVerified'>): Promise<Buffer> {
  let bytes: Buffer;
  if (deps.downloadVerified) {
    bytes = await deps.downloadVerified(change.artifact);
  } else {
    const url = change.artifact.hostedUrl ?? change.artifact.originUrl;
    assertHttps(url, 'artifact download URL');

    const res = await deps.fetch(url);
    if (!res.ok) {
      throw new Error(`artifact download failed (${res.status})`);
    }
    assertHttps(res.url, 'artifact download URL (after redirect)');

    bytes = Buffer.from(await res.arrayBuffer());
  }
  const digest = deps.sha256(bytes);
  if (digest.toLowerCase() !== change.artifact.sha256.toLowerCase()) {
    // Verified BEFORE writing: no write of any kind (temp or final) has happened yet, so a
    // mismatch leaves the filesystem completely untouched — nothing to clean up.
    throw new Error('artifact sha256 mismatch');
  }

  return bytes;
}

export async function writeArtifact(change: ArtifactChange, deps: ArtifactWriteDeps): Promise<void> {
  const bytes = await prepareArtifact(change, deps);
  deps.mkdirSync(dirname(change.targetPath), { recursive: true });
  const tmpPath = tempPathFor(change.targetPath);
  deps.writeFile(tmpPath, bytes);
  deps.rename(tmpPath, change.targetPath);
}
