import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BenchmarkTarget, RigResult, RigResultsResponse } from '../../shared/bench-types';
import { findTargetForSlug } from './targets';

// Reads this machine's own sealed rigbench bundles for one game and summarises them for the
// "On this rig" readout on the game detail page.
//
// Straight from disk, never the network: each bundle under <bench>/bundles/<runId>/ carries a
// metrics.json (fps_avg, fps_1pct_low, frametime_p50_ms …, rigbench/internal/metrics/metrics.go)
// and a manifest.json (workload, settings, started_at, file hashes, rigbench/internal/bundle/
// manifest.go). Nothing is shown unless the bundle still matches its seal — the same check
// rigbench's own bundle.Verify makes (bundle.go): every payload file's sha256 against
// manifest.files, then the sha256 of manifest.json's raw bytes against seal.json's
// manifest_sha256. A number the product can't stand behind is worse than no number.

const MANIFEST = 'manifest.json';
const SEAL = 'seal.json';
const METRICS = 'metrics.json';

export interface ResultsDeps {
  listDir: (path: string) => Promise<Array<{ name: string; isDir: boolean }>>;
  readFile: (path: string) => Promise<Buffer>;
  stat: (path: string) => Promise<{ size: number; mtimeMs: number }>;
}

export const nodeResultsDeps: ResultsDeps = {
  listDir: async (path) =>
    (await readdir(path, { withFileTypes: true })).map((e) => ({ name: e.name, isDir: e.isDirectory() })),
  readFile: (path) => readFile(path),
  stat: async (path) => {
    const s = await stat(path);
    return { size: s.size, mtimeMs: s.mtimeMs };
  },
};

interface Manifest {
  runId: string;
  deviceId: string;
  workload: string;
  settings: Record<string, string>;
  settingsHash: string;
  steamBuildId: string;
  startedAt: string;
  startedMs: number;
  files: Record<string, string>;
  bundleHash: string;
}

interface Metrics {
  fpsAvg: number;
  /** null when absent or not a finite number: unknown, never a measured 0. */
  fps1Low: number | null;
  frametimeP50Ms: number | null;
  aggregate: boolean;
  frameCapHz: number | null;
  pairedPresents: boolean;
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function stringMap(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== 'string') return null;
    out[k] = val;
  }
  return out;
}

/** Fails closed to null on anything that doesn't shape up — a bundle this build can't read is
 *  left out, never guessed at. */
export function parseManifest(raw: Buffer): Manifest | null {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw.toString('utf-8')); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  const runId = str(m.run_id);
  const workload = str(m.workload);
  const startedAt = str(m.started_at);
  const files = stringMap(m.files);
  const bundleHash = str(m.bundle_hash);
  if (!runId || !workload || !startedAt || !files || !bundleHash) return null;
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs)) return null;
  return {
    runId, workload, startedAt, startedMs, files, bundleHash,
    deviceId: str(m.device_id) ?? '',
    settings: stringMap(m.settings) ?? {},
    settingsHash: str(m.settings_hash) ?? '',
    steamBuildId: str(m.steam_build_id) ?? '',
  };
}

export function parseMetrics(raw: Buffer): Metrics | null {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw.toString('utf-8')); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  const fpsAvg = finite(m.fps_avg);
  if (fpsAvg === null || fpsAvg <= 0) return null;
  return {
    fpsAvg,
    fps1Low: finite(m.fps_1pct_low),
    frametimeP50Ms: finite(m.frametime_p50_ms),
    aggregate: m.aggregate === true,
    frameCapHz: finite(m.frame_cap_hz),
    pairedPresents: m.paired_presents === true,
  };
}

/** Verification outcomes by bundle dir, reused while nothing in the bundle has changed.
 *  Hashing every payload file (frames.csv runs to megabytes) on each open of a game's page would
 *  redo identical work in the main process. The key is the manifest's own hash plus every file's
 *  name, size and mtime, seal.json included, so any write to the bundle forces a fresh check. */
const verifyCache = new Map<string, { key: string; ok: boolean }>();

/** Parsed manifests by bundle dir, reused while manifest.json's size and mtime are unchanged.
 *  Every game's readout scans the whole bundles directory to find its own bundles, and Home asks
 *  for several games at once; without this each ask re-reads and re-parses every manifest. */
const manifestCache = new Map<string, { key: string; raw: Buffer; manifest: Manifest | null }>();

async function readManifestCached(dir: string, deps: ResultsDeps): Promise<{ raw: Buffer; manifest: Manifest | null }> {
  const path = join(dir, MANIFEST);
  const st = await deps.stat(path);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = manifestCache.get(dir);
  if (hit?.key === key) return hit;
  const raw = await deps.readFile(path);
  const entry = { key, raw, manifest: parseManifest(raw) };
  manifestCache.set(dir, entry);
  return entry;
}

/** Test-only: forget cached verification outcomes and manifests. */
export function __resetResultsCache(): void {
  verifyCache.clear();
  manifestCache.clear();
}

/** rigbench's bundle.Verify, minus the signature check (local bundles are unsigned). */
async function verifyBundle(dir: string, manifest: Manifest, manifestRaw: Buffer, deps: ResultsDeps): Promise<boolean> {
  try {
    const files = (await deps.listDir(dir)).filter((e) => !e.isDir);
    const stats = await Promise.all(files.map((f) => deps.stat(join(dir, f.name))));
    const key = [sha256(manifestRaw), ...files.map((f, i) => `${f.name}:${stats[i].size}:${stats[i].mtimeMs}`).sort()].join('|');
    const cached = verifyCache.get(dir);
    if (cached?.key === key) return cached.ok;

    const ok = await (async () => {
      const payload = files.filter((e) => e.name !== MANIFEST && e.name !== SEAL);
      if (payload.length !== Object.keys(manifest.files).length) return false;
      const hashes = await Promise.all(payload.map(async ({ name }) => sha256(await deps.readFile(join(dir, name)))));
      if (payload.some(({ name }, i) => manifest.files[name] !== hashes[i])) return false;
      const seal = JSON.parse((await deps.readFile(join(dir, SEAL))).toString('utf-8')) as Record<string, unknown>;
      return str(seal.manifest_sha256) === sha256(manifestRaw);
    })();
    verifyCache.set(dir, { key, ok });
    return ok;
  } catch {
    return false;
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Median of the passes' values, or null if any pass lacks one: a figure some passes never
 *  measured isn't known for the group. */
function medianOrNull(xs: Array<number | null>): number | null {
  return xs.some((x) => x === null) ? null : median(xs as number[]);
}

/** A stable key for a settings map: sorted entries, so key order in the manifest can't split a group. */
const settingsKey = (s: Record<string, string>) =>
  JSON.stringify(Object.keys(s).sort().map((k) => [k, s[k]]));

const sameGroup = (a: Manifest, b: Manifest) =>
  a.deviceId === b.deviceId && a.settingsHash === b.settingsHash && a.steamBuildId === b.steamBuildId
  && settingsKey(a.settings) === settingsKey(b.settings);

/**
 * Summarise the sealed bundles in `bundlesDir` whose workload is `recipeId`.
 *
 * Bundles are walked newest first. The first one that verifies and has usable metrics sets the
 * group: device, settings hash, Steam build, and the recorded settings map itself (so a
 * `vsync: off` run never pools with a capped one under the same hash). After that only bundles in
 * the same group are verified, so a long history for other settings costs one small manifest read
 * each. A bundle
 * that fails verification counts toward `rejected`. One flagged `paired_presents` (fps_avg
 * roughly doubled, metrics.go) is dropped; rigbench refuses to seal those, so it shouldn't occur.
 */
export async function readRigResults(
  bundlesDir: string, recipeId: string, deps: ResultsDeps = nodeResultsDeps,
): Promise<{ status: 'none'; rejected: number } | { status: 'ok'; result: RigResult }> {
  let entries: Array<{ name: string; isDir: boolean }>;
  try { entries = await deps.listDir(bundlesDir); } catch { return { status: 'none', rejected: 0 }; }

  const read = await Promise.all(entries.filter((e) => e.isDir).map(async (e) => {
    const dir = join(bundlesDir, e.name);
    try {
      const parsed = await readManifestCached(dir, deps);
      return parsed.manifest && parsed.manifest.workload === recipeId ? { dir, manifest: parsed.manifest, raw: parsed.raw } : null;
    } catch {
      return null;
    }
  }));
  const candidates = read.filter((c): c is { dir: string; manifest: Manifest; raw: Buffer } => c !== null);
  candidates.sort((a, b) => b.manifest.startedMs - a.manifest.startedMs);

  let rejected = 0;
  let lead: Manifest | null = null;
  const group: Metrics[] = [];
  for (const c of candidates) {
    if (lead && !sameGroup(lead, c.manifest)) continue;
    if (!(await verifyBundle(c.dir, c.manifest, c.raw, deps))) { rejected += 1; continue; }
    let metrics: Metrics | null = null;
    try { metrics = parseMetrics(await deps.readFile(join(c.dir, METRICS))); } catch { metrics = null; }
    if (!metrics || metrics.pairedPresents) continue;
    lead ??= c.manifest;
    group.push(metrics);
  }
  if (!lead || group.length === 0) return { status: 'none', rejected };

  const anyAggregate = group.some((m) => m.aggregate);
  const caps = group.map((m) => m.frameCapHz).filter((hz): hz is number => hz !== null);
  const result: RigResult = {
    passes: group.length,
    fpsAvg: median(group.map((m) => m.fpsAvg)),
    fps1Low: anyAggregate ? null : medianOrNull(group.map((m) => m.fps1Low)),
    frametimeP50Ms: anyAggregate ? null : medianOrNull(group.map((m) => m.frametimeP50Ms)),
    frameCapHz: caps.length ? Math.max(...caps) : null,
    settings: lead.settings,
    measuredAt: lead.startedAt,
    runId: lead.runId,
    bundleHash: lead.bundleHash,
    rejected,
  };
  return { status: 'ok', result };
}

export interface GameResultsDeps {
  /** loadBenchmarkTargetsStatus: the live feed, and whether it was actually reached. */
  loadTargets: () => Promise<{ ok: true; targets: BenchmarkTarget[] } | { ok: false }>;
  /** The recipe this machine last saw the game use (recipe-index.ts), for offline reads. */
  knownRecipe: (gameSlug: string) => string | undefined;
  remember: (gameSlug: string, recipeId: string) => void;
  bundlesDir: string;
  fs?: ResultsDeps;
}

/**
 * The "On this rig" answer for one game.
 *
 * Reading results only needs the game's recipe id (bundles are filed by it), and that mapping
 * is safe to remember: unlike RUNNING a benchmark, where a stale recipe would measure the wrong
 * thing (targets.ts), a remembered id just finds the bundles already on disk. So a live target
 * is remembered whenever one is seen, and used from memory when the feed can't be reached.
 * Only a feed that was reached and has no target for the game reads as 'no-target'.
 */
export async function readResultsForGame(gameSlug: string, deps: GameResultsDeps): Promise<RigResultsResponse> {
  const loaded = await deps.loadTargets();
  const target = loaded.ok ? findTargetForSlug(loaded.targets, gameSlug) : undefined;
  if (target) deps.remember(gameSlug, target.rigbenchRecipeId);
  const recipeId = target?.rigbenchRecipeId ?? deps.knownRecipe(gameSlug);
  if (!recipeId) return loaded.ok ? { status: 'no-target' } : { status: 'unavailable' };
  const res = await readRigResults(deps.bundlesDir, recipeId, deps.fs);
  // Runnable either way: an untested game offers its first run, a measured one offers Run again.
  return { ...res, runnable: Boolean(target) };
}
