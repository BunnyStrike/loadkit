import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetResultsCache, nodeResultsDeps, readResultsForGame, readRigResults, type ResultsDeps } from './results';
import type { BenchmarkTarget } from '../../shared/bench-types';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'rig-results-')); __resetResultsCache(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** Writes a bundle the way rigbench seals one: payload files, a manifest listing their hashes,
 *  and a seal.json holding the sha256 of the manifest's exact bytes. */
function bundle(runId: string, opts: {
  workload?: string; startedAt: string; settingsHash?: string; deviceId?: string;
  metrics?: Record<string, unknown>; settings?: Record<string, string>;
}) {
  const dir = join(root, runId);
  mkdirSync(dir);
  const metrics = JSON.stringify(opts.metrics ?? { frame_count: 1000, fps_avg: 74, fps_1pct_low: 58, frametime_p50_ms: 13.5 });
  const frames = 'frame,ms\n1,13.4\n';
  writeFileSync(join(dir, 'metrics.json'), metrics);
  writeFileSync(join(dir, 'frames.csv'), frames);
  const manifest = JSON.stringify({
    run_id: runId, device_id: opts.deviceId ?? 'rig-1', workload: opts.workload ?? 'elden-ring',
    settings: opts.settings ?? { preset: 'High', resolution: '2560x1440' },
    settings_hash: opts.settingsHash ?? 's1', steam_build_id: '17849321', started_at: opts.startedAt,
    files: { 'metrics.json': sha(metrics), 'frames.csv': sha(frames) }, bundle_hash: `hash-${runId}`,
  });
  writeFileSync(join(dir, 'manifest.json'), manifest);
  writeFileSync(join(dir, 'seal.json'), JSON.stringify({ schema: 'seal/v1', manifest_sha256: sha(manifest), signature: null }));
  return dir;
}

describe('readRigResults', () => {
  it('reports none when the bundles directory does not exist', async () => {
    expect(await readRigResults(join(root, 'missing'), 'elden-ring')).toEqual({ status: 'none', rejected: 0 });
  });

  it('summarises the passes of the newest settings group as medians', async () => {
    bundle('p1', { startedAt: '2026-09-18T10:00:00Z', metrics: { fps_avg: 70, fps_1pct_low: 55, frametime_p50_ms: 14 } });
    bundle('p2', { startedAt: '2026-09-18T10:05:00Z', metrics: { fps_avg: 74, fps_1pct_low: 58, frametime_p50_ms: 13.5 } });
    bundle('p3', { startedAt: '2026-09-18T10:10:00Z', metrics: { fps_avg: 76, fps_1pct_low: 60, frametime_p50_ms: 13 } });
    // Older run at different settings: not comparable, so not averaged in.
    bundle('old', { startedAt: '2026-08-01T10:00:00Z', settingsHash: 's0', metrics: { fps_avg: 30, fps_1pct_low: 20, frametime_p50_ms: 33 } });
    // Another game's bundle.
    bundle('other', { startedAt: '2026-09-19T10:00:00Z', workload: 'hades-ii' });

    const res = await readRigResults(root, 'elden-ring');
    expect(res).toEqual({
      status: 'ok',
      result: {
        passes: 3, fpsAvg: 74, fps1Low: 58, frametimeP50Ms: 13.5, frameCapHz: null,
        settings: { preset: 'High', resolution: '2560x1440' }, measuredAt: '2026-09-18T10:10:00Z',
        runId: 'p3', bundleHash: 'hash-p3', rejected: 0,
      },
    });
  });

  it('leaves out a bundle whose payload no longer matches its seal, and says so', async () => {
    bundle('good', { startedAt: '2026-09-18T10:00:00Z' });
    const bad = bundle('tampered', { startedAt: '2026-09-18T11:00:00Z', metrics: { fps_avg: 999, fps_1pct_low: 900 } });
    writeFileSync(join(bad, 'metrics.json'), JSON.stringify({ fps_avg: 999, fps_1pct_low: 950 }));

    const res = await readRigResults(root, 'elden-ring');
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.result.fpsAvg).toBe(74);
    expect(res.result.runId).toBe('good');
    expect(res.result.rejected).toBe(1);
  });

  it('rejects a bundle whose manifest was edited after sealing', async () => {
    const dir = bundle('edited', { startedAt: '2026-09-18T10:00:00Z' });
    const manifestPath = join(dir, 'manifest.json');
    const { readFileSync } = await import('node:fs');
    writeFileSync(manifestPath, readFileSync(manifestPath, 'utf-8').replace('"High"', '"Ultra"'));
    expect(await readRigResults(root, 'elden-ring')).toEqual({ status: 'none', rejected: 1 });
  });

  it('rejects a bundle with an extra payload file the manifest does not list', async () => {
    const dir = bundle('extra', { startedAt: '2026-09-18T10:00:00Z' });
    writeFileSync(join(dir, 'injected.csv'), 'x');
    expect(await readRigResults(root, 'elden-ring')).toEqual({ status: 'none', rejected: 1 });
  });

  // metrics.go: an aggregate-only capture zero-fills its lows and frametimes. Those must read
  // as unknown, never as a measured 0.
  it('reports lows as unknown when a pass is aggregate-only', async () => {
    bundle('agg', { startedAt: '2026-09-18T10:00:00Z', metrics: { fps_avg: 90, fps_1pct_low: 0, frametime_p50_ms: 0, aggregate: true } });
    const res = await readRigResults(root, 'elden-ring');
    expect(res.status === 'ok' && res.result).toMatchObject({ fpsAvg: 90, fps1Low: null, frametimeP50Ms: null });
  });

  // A non-aggregate pass that simply lacks a low (older rigbench, or a null in the JSON) must
  // read as unknown for the group, never be averaged in as 0.
  it('reads a missing low or frametime as unknown, never 0', async () => {
    bundle('a', { startedAt: '2026-09-18T10:00:00Z', metrics: { fps_avg: 70, fps_1pct_low: 55, frametime_p50_ms: 14 } });
    bundle('b', { startedAt: '2026-09-18T10:05:00Z', metrics: { fps_avg: 74, frametime_p50_ms: null } });
    const res = await readRigResults(root, 'elden-ring');
    expect(res.status === 'ok' && res.result).toMatchObject({ passes: 2, fpsAvg: 72, fps1Low: null, frametimeP50Ms: null });
  });

  it('does not re-hash an unchanged bundle, and re-checks one that changed', async () => {
    const dir = bundle('p1', { startedAt: '2026-09-18T10:00:00Z' });
    let reads = 0;
    const counting: ResultsDeps = { ...nodeResultsDeps, readFile: (p) => { reads += 1; return nodeResultsDeps.readFile(p); } };
    await readRigResults(root, 'elden-ring', counting);
    const first = reads;
    reads = 0;
    await readRigResults(root, 'elden-ring', counting);
    // Second pass: manifest + metrics only; payload hashing and seal read are cached.
    expect(reads).toBeLessThan(first);
    writeFileSync(join(dir, 'frames.csv'), 'frame,ms\n1,99.9\n2,1\n');
    expect(await readRigResults(root, 'elden-ring', counting)).toEqual({ status: 'none', rejected: 1 });
  });

  it('carries a detected frame cap through', async () => {
    bundle('cap', { startedAt: '2026-09-18T10:00:00Z', metrics: { fps_avg: 59.9, fps_1pct_low: 58, frametime_p50_ms: 16.7, frame_cap_hz: 60 } });
    const res = await readRigResults(root, 'elden-ring');
    expect(res.status === 'ok' && res.result.frameCapHz).toBe(60);
  });

  it('drops a paired-presents pass, whose fps_avg is roughly doubled', async () => {
    bundle('paired', { startedAt: '2026-09-18T10:00:00Z', metrics: { fps_avg: 140, fps_1pct_low: 60, paired_presents: true } });
    expect(await readRigResults(root, 'elden-ring')).toEqual({ status: 'none', rejected: 0 });
  });

  // Bundles from capture_source "benchmark" carry an empty settings_hash, so the hash alone let a
  // 60 Hz-capped run average with an uncapped one (and 1080p with 1440p).
  it('never averages runs whose recorded settings differ, even with the same settings hash', async () => {
    bundle('capped', { startedAt: '2026-09-23T10:00:00Z', settingsHash: '', settings: { resolution: '3440x1440' }, metrics: { fps_avg: 60, fps_1pct_low: 0, aggregate: true } });
    bundle('uncapped', { startedAt: '2026-09-23T11:00:00Z', settingsHash: '', settings: { resolution: '3440x1440', vsync: 'off' }, metrics: { fps_avg: 138, fps_1pct_low: 0, aggregate: true } });
    const res = await readRigResults(root, 'elden-ring');
    expect(res.status === 'ok' && res.result).toMatchObject({ passes: 1, fpsAvg: 138, settings: { resolution: '3440x1440', vsync: 'off' } });
  });
});

describe('readResultsForGame', () => {
  const target = (slug: string, recipe: string) => ({ gameSlug: slug, rigbenchRecipeId: recipe } as unknown as BenchmarkTarget);
  const deps = (over: Partial<Parameters<typeof readResultsForGame>[1]> = {}) => {
    const remembered: Record<string, string> = {};
    return {
      remembered,
      d: {
        loadTargets: async () => ({ ok: true as const, targets: [target('elden-ring', 'elden-ring')] }),
        knownRecipe: (slug: string) => remembered[slug],
        remember: (slug: string, recipe: string) => { remembered[slug] = recipe; },
        bundlesDir: root,
        ...over,
      },
    };
  };

  it('reads results through the live target and remembers its recipe', async () => {
    bundle('p1', { startedAt: '2026-09-18T10:00:00Z' });
    const { d, remembered } = deps();
    expect((await readResultsForGame('elden-ring', d)).status).toBe('ok');
    expect(remembered['elden-ring']).toBe('elden-ring');
  });

  // The review finding: offline, the feed returns nothing, which used to read as "LoadKit can't
  // benchmark this game" while its sealed results sat on disk.
  it('still reads results offline through the remembered recipe', async () => {
    bundle('p1', { startedAt: '2026-09-18T10:00:00Z' });
    const res = await readResultsForGame('elden-ring', deps({ loadTargets: async () => ({ ok: false }), knownRecipe: () => 'elden-ring' }).d);
    expect(res.status).toBe('ok');
  });

  it('is unavailable, not no-target, offline with nothing remembered', async () => {
    expect(await readResultsForGame('elden-ring', deps({ loadTargets: async () => ({ ok: false }) }).d)).toEqual({ status: 'unavailable' });
  });

  it('is no-target only when the feed was reached and has none', async () => {
    expect(await readResultsForGame('balatro', deps().d)).toEqual({ status: 'no-target' });
  });

  // "Run again" on a measured readout needs the same answer an untested one gets.
  it('marks a measured result runnable only when a live target exists', async () => {
    bundle('p1', { startedAt: '2026-09-18T10:00:00Z' });
    expect(await readResultsForGame('elden-ring', deps().d)).toMatchObject({ status: 'ok', runnable: true });
    expect(await readResultsForGame('elden-ring', deps({ loadTargets: async () => ({ ok: false }), knownRecipe: () => 'elden-ring' }).d))
      .toMatchObject({ status: 'ok', runnable: false });
  });

  it('marks an empty result runnable only when a live target exists', async () => {
    expect(await readResultsForGame('elden-ring', deps().d)).toEqual({ status: 'none', rejected: 0, runnable: true });
    expect(await readResultsForGame('elden-ring', deps({ loadTargets: async () => ({ ok: false }), knownRecipe: () => 'elden-ring' }).d))
      .toEqual({ status: 'none', rejected: 0, runnable: false });
  });
});
