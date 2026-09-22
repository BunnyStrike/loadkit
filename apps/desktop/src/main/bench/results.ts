import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RigResult, RigResultsResponse } from '../../shared/bench-types';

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
}

export const nodeResultsDeps: ResultsDeps = {
  listDir: async (path) =>
    (await readdir(path, { withFileTypes: true })).map((e) => ({ name: e.name, isDir: e.isDirectory() })),
  readFile: (path) => readFile(path),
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
  fps1Low: number;
  frametimeP50Ms: number;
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
    fps1Low: finite(m.fps_1pct_low) ?? 0,
    frametimeP50Ms: finite(m.frametime_p50_ms) ?? 0,
    aggregate: m.aggregate === true,
    frameCapHz: finite(m.frame_cap_hz),
    pairedPresents: m.paired_presents === true,
  };
}

/** rigbench's bundle.Verify, minus the signature check (local bundles are unsigned). */
async function verifyBundle(dir: string, manifest: Manifest, manifestRaw: Buffer, deps: ResultsDeps): Promise<boolean> {
  try {
    const payload = (await deps.listDir(dir)).filter((e) => !e.isDir && e.name !== MANIFEST && e.name !== SEAL);
    if (payload.length !== Object.keys(manifest.files).length) return false;
    for (const { name } of payload) {
      const want = manifest.files[name];
      if (!want || sha256(await deps.readFile(join(dir, name))) !== want) return false;
    }
    const seal = JSON.parse((await deps.readFile(join(dir, SEAL))).toString('utf-8')) as Record<string, unknown>;
    return str(seal.manifest_sha256) === sha256(manifestRaw);
  } catch {
    return false;
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const sameGroup = (a: Manifest, b: Manifest) =>
  a.deviceId === b.deviceId && a.settingsHash === b.settingsHash && a.steamBuildId === b.steamBuildId;

/**
 * Summarise the sealed bundles in `bundlesDir` whose workload is `recipeId`.
 *
 * Bundles are walked newest first. The first one that verifies and has usable metrics sets the
 * group (device, settings hash, Steam build); after that only bundles in the same group are
 * verified, so a long history for other settings costs one small manifest read each. A bundle
 * that fails verification counts toward `rejected`. One flagged `paired_presents` (fps_avg
 * roughly doubled, metrics.go) is dropped; rigbench refuses to seal those, so it shouldn't occur.
 */
export async function readRigResults(
  bundlesDir: string, recipeId: string, deps: ResultsDeps = nodeResultsDeps,
): Promise<Exclude<RigResultsResponse, { status: 'no-target' }>> {
  let entries: Array<{ name: string; isDir: boolean }>;
  try { entries = await deps.listDir(bundlesDir); } catch { return { status: 'none', rejected: 0 }; }

  const candidates: Array<{ dir: string; manifest: Manifest; raw: Buffer }> = [];
  for (const e of entries) {
    if (!e.isDir) continue;
    const dir = join(bundlesDir, e.name);
    let raw: Buffer;
    try { raw = await deps.readFile(join(dir, MANIFEST)); } catch { continue; }
    const manifest = parseManifest(raw);
    if (manifest && manifest.workload === recipeId) candidates.push({ dir, manifest, raw });
  }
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
    fps1Low: anyAggregate ? null : median(group.map((m) => m.fps1Low)),
    frametimeP50Ms: anyAggregate ? null : median(group.map((m) => m.frametimeP50Ms)),
    frameCapHz: caps.length ? Math.max(...caps) : null,
    settings: lead.settings,
    measuredAt: lead.startedAt,
    runId: lead.runId,
    bundleHash: lead.bundleHash,
    rejected,
  };
  return { status: 'ok', result };
}
