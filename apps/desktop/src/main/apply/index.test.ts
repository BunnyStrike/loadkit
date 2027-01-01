import { describe, expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { planRecipe, applyRecipe, revertRecipe, recipeApplyStatus, hasJournalRecord, hasRevertRecord, archiveFootprints, type ApplyDeps, pruneEmptyDirs } from './index';
import { hashSteps, readJournal, upsertJournal } from './journal';
import type { RecipeEntry, StepEntry } from '../../shared/types';
import type { AppliedOutput, MachineFacts, JournalRecord } from './types';

const facts: MachineFacts = { installDir: '/games/foo' };

const configStep = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit',
  configPathRoot: 'install-dir',
  configFile: 'options.ini',
  configKey: 'VSync',
  configValue: '0',
  configFormat: 'ini',
  ...overrides,
});

const configStep2 = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit',
  configPathRoot: 'install-dir',
  configFile: 'other.ini',
  configKey: 'Fullscreen',
  configValue: 'false',
  configFormat: 'ini',
  ...overrides,
});

const manualStep = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'launch-option',
  launchOption: '-novid',
  ...overrides,
});

const artifactStep = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'artifact',
  artifact: { name: 'fixup.dll', originUrl: 'https://origin.example/fixup.dll', sha256: 'ABCDEF01' },
  artifactDest: 'plugins/fixup.dll',
  ...overrides,
});

const recipe = (overrides: Partial<RecipeEntry> = {}): RecipeEntry => ({
  id: 'r1',
  title: 'Fix stutter',
  category: 'fix',
  riskClass: 'standard',
  problem: 'Stutter on launch',
  introText: 'This fixes the stutter people see on launch.',
  steps: [configStep()],
  appliesTo: ['steam-deck'],
  provenance: [],
  verifiedOn: [],
  ...overrides,
});

/** In-memory "disk" shared by both game files and the journal file, keyed by path. Backs every
 *  fs-shaped dep applyRecipe/revertRecipe/recipeApplyStatus need — string view for config-edit's
 *  readFile/writeFile, byte view for backup/restore and the journal's own JsonFileStore. */
function fakeDisk(files: Record<string, string> = {}) {
  const map = new Map<string, Buffer>(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  const calls = { writeFile: [] as string[], deleteFile: [] as string[], mkdirSync: [] as string[] };
  return {
    map,
    calls,
    readFile: (p: string) => (map.has(p) ? map.get(p)!.toString() : null),
    exists: (p: string) => map.has(p),
    readFileBytes: (p: string) => (map.has(p) ? Buffer.from(map.get(p)!) : null),
    writeFile: (p: string, s: string) => {
      calls.writeFile.push(p);
      map.set(p, Buffer.from(s));
    },
    writeFileBytes: (p: string, b: Buffer) => {
      calls.writeFile.push(p);
      map.set(p, Buffer.from(b));
    },
    deleteFile: (p: string) => {
      calls.deleteFile.push(p);
      map.delete(p);
    },
    mkdirSync: (p: string) => calls.mkdirSync.push(p),
    rename: (from: string, to: string) => {
      const b = map.get(from);
      if (b) map.set(to, b);
      map.delete(from);
    },
    fetch: vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      url,
      arrayBuffer: async () => Buffer.from('verified-bytes').buffer as ArrayBuffer,
    })),
    sha256: vi.fn((_bytes: Buffer) => 'abcdef01'),
  };
}

/** journal.ts's own FsLike shape, layered on the same in-memory disk map so a test can assert
 *  end-to-end: applyRecipe wrote a real JournalRecord readJournal can read back. */
function fakeJournalFs(disk: ReturnType<typeof fakeDisk>) {
  return {
    readFileSync: (p: string) => {
      const b = disk.map.get(p);
      if (!b) throw new Error('ENOENT');
      return b;
    },
    writeFileSync: (p: string, b: Buffer) => void disk.map.set(p, b),
    existsSync: (p: string) => disk.map.has(p),
    rmSync: (p: string) => void disk.map.delete(p),
    mkdirSync: () => {},
  };
}

function makeDeps(disk: ReturnType<typeof fakeDisk>, overrides: Partial<ApplyDeps> = {}): ApplyDeps {
  return {
    readFile: disk.readFile,
    exists: disk.exists,
    readFileBytes: disk.readFileBytes,
    writeFileBytes: disk.writeFileBytes,
    deleteFile: disk.deleteFile,
    writeFile: disk.writeFile,
    fetch: disk.fetch,
    sha256: disk.sha256,
    mkdirSync: disk.mkdirSync,
    rename: disk.rename,
    journal: { userDataDir: '/u', fs: fakeJournalFs(disk) },
    gameKey: 'g1',
    now: () => '2026-08-14T00:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------
describe('planRecipe — dispatch by step kind', () => {
  it('dispatches config-edit to planConfigEdit (planned)', () => {
    const disk = fakeDisk();
    const r = planRecipe(recipe({ steps: [configStep()] }), facts, disk);
    expect(r.planned).toHaveLength(1);
    expect(r.planned[0].kind).toBe('config-edit');
    expect(r.manual).toHaveLength(0);
    expect(r.refused).toHaveLength(0);
  });

  it('dispatches artifact to planArtifact (planned)', () => {
    const disk = fakeDisk();
    const r = planRecipe(recipe({ steps: [artifactStep()] }), facts, disk);
    expect(r.planned).toHaveLength(1);
    expect(r.planned[0].kind).toBe('artifact');
  });

  it('dispatches any other kind to manual with a reason', () => {
    const disk = fakeDisk();
    const r = planRecipe(recipe({ steps: [manualStep()] }), facts, disk);
    expect(r.planned).toHaveLength(0);
    expect(r.manual).toEqual([{ stepIndex: 0, reason: expect.stringMatching(/launch-option/) }]);
  });

  it('collects refused steps separately (e.g. a path-traversal artifact dest)', () => {
    const disk = fakeDisk();
    const r = planRecipe(recipe({ steps: [artifactStep({ artifactDest: '../../etc/x' })] }), facts, disk);
    expect(r.refused).toEqual([{ stepIndex: 0, reason: expect.any(String) }]);
    expect(r.planned).toHaveLength(0);
  });

  it('preserves stepIndex across a mixed recipe', () => {
    const disk = fakeDisk();
    const r = planRecipe(recipe({ steps: [manualStep(), configStep()] }), facts, disk);
    expect(r.manual).toEqual([{ stepIndex: 0, reason: expect.any(String) }]);
    expect(r.planned[0].stepIndex).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
describe('applyRecipe — mixed recipe (config-edit + manual)', () => {
  it('reports appliedCount:1, manualCount:1 and journals 1 change + 1 backup', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [configStep(), manualStep()] });

    const result = await applyRecipe(rec, facts, deps);

    expect(result).toEqual({ ok: true, appliedCount: 1, manualCount: 1 });
    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('VSync=0\n');

    const journalRaw = JSON.parse(disk.map.get('/u/loadkit/apply-journal.json')!.toString()) as JournalRecord[];
    expect(journalRaw).toHaveLength(1);
    expect(journalRaw[0].recipeId).toBe('r1');
    expect(journalRaw[0].gameKey).toBe('g1');
    expect(journalRaw[0].changes).toHaveLength(1);
    expect(journalRaw[0].backups).toEqual([{ path: '/games/foo/options.ini', base64: Buffer.from('VSync=1\n').toString('base64') }]);
    expect(journalRaw[0].stepsHash).toBe(hashSteps(rec.steps));
    expect(journalRaw[0].appliedAt).toBe('2026-08-14T00:00:00.000Z');
  });
});

describe('applyRecipe — automatic request', () => {
  // An automatic apply runs with nobody watching. If any step needs a person, writing the other
  // steps and reporting success would leave the recipe half-done with nothing prompting for the rest.
  it('refuses, writing nothing, when any step would be left to a person', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk, { automatic: true });
    const result = await applyRecipe(recipe({ steps: [configStep(), manualStep()] }), facts, deps);
    expect(result.ok).toBe(false);
    expect(disk.calls.writeFile).toEqual([]);
  });

  it('applies a recipe whose every step is executable', async () => {
    const disk = fakeDisk();
    const result = await applyRecipe(recipe(), facts, makeDeps(disk, { automatic: true }));
    expect(result).toMatchObject({ ok: true, manualCount: 0 });
  });
});

describe('applyRecipe — refused step', () => {
  it('applies nothing and returns ok:false when any step is refused', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [configStep(), artifactStep({ artifactDest: '../../escape.dll' })] });

    const result = await applyRecipe(rec, facts, deps);

    expect(result.ok).toBe(false);
    // Nothing written: the config-edit target is untouched, and no journal file was created.
    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('VSync=1\n');
    expect(disk.map.has('/u/loadkit/apply-journal.json')).toBe(false);
  });
});

describe('applyRecipe — ATOMICITY: a mid-recipe write failure restores every touched file', () => {
  it('restores BOTH target files to their pre-apply bytes when the 2nd writer throws', async () => {
    const disk = fakeDisk({
      '/games/foo/options.ini': 'VSync=1\n',
      '/games/foo/other.ini': 'Fullscreen=true\n',
    });
    let writeCount = 0;
    const throwingWriteFile = (p: string, s: string) => {
      writeCount += 1;
      if (writeCount === 2) throw new Error('disk full');
      disk.writeFile(p, s);
    };
    const deps = makeDeps(disk, { writeFile: throwingWriteFile });
    const rec = recipe({ steps: [configStep(), configStep2()] });

    const result = await applyRecipe(rec, facts, deps);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected ok:false');
    expect(result.reason).toMatch(/disk full/);
    // Both files byte-identical to their pre-apply content — the successful FIRST write was
    // rolled back too, not just the one that threw.
    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('VSync=1\n');
    expect(disk.map.get('/games/foo/other.ini')!.toString()).toBe('Fullscreen=true\n');
    // No journal record written for a failed apply.
    expect(disk.map.has('/u/loadkit/apply-journal.json')).toBe(false);
  });

  it('deletes a file that did not exist before, on restore-after-failure', async () => {
    const disk = fakeDisk({ '/games/foo/other.ini': 'Fullscreen=true\n' }); // options.ini does NOT exist yet
    let writeCount = 0;
    const throwingWriteFile = (p: string, s: string) => {
      writeCount += 1;
      if (writeCount === 2) throw new Error('disk full');
      disk.writeFile(p, s);
    };
    const deps = makeDeps(disk, { writeFile: throwingWriteFile });
    const rec = recipe({ steps: [configStep(), configStep2()] });

    const result = await applyRecipe(rec, facts, deps);

    expect(result.ok).toBe(false);
    expect(disk.map.has('/games/foo/options.ini')).toBe(false);
    expect(disk.map.get('/games/foo/other.ini')!.toString()).toBe('Fullscreen=true\n');
  });
});

describe('applyRecipe — same-file config-edit chaining (no silent data loss)', () => {
  it('composes two config-edits to the SAME file so both keys survive, and revert restores the true original', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'Other=1\n' });
    const deps = makeDeps(disk);
    const rec = recipe({
      steps: [
        configStep({ configFile: 'options.ini', configKey: 'VSync', configValue: '0' }),
        configStep({ configFile: 'options.ini', configKey: 'Fullscreen', configValue: 'false' }),
      ],
    });

    const result = await applyRecipe(rec, facts, deps);

    expect(result).toEqual({ ok: true, appliedCount: 2, manualCount: 0 });
    const finalContent = disk.map.get('/games/foo/options.ini')!.toString();
    // Both edits must survive — the second plan must have seen the first plan's `after`, not
    // stale on-disk bytes, or the second write silently clobbers the first (the reported bug).
    expect(finalContent).toContain('VSync=0');
    expect(finalContent).toContain('Fullscreen=false');

    await revertRecipe('r1', deps);
    // Backup was keyed off the TRUE original (pre-plan) bytes, so revert must land back on the
    // pristine file regardless of how many same-file edits were chained on top of it.
    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('Other=1\n');
  });
});

// ---------------------------------------------------------------------------------------------
describe('revertRecipe', () => {
  it('restores backup bytes, deletes a file that did not exist before, and removes the journal record', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [configStep(), configStep2()] }); // options.ini + other.ini; neither exists yet
    await applyRecipe(rec, facts, deps);
    expect(disk.map.has('/games/foo/options.ini')).toBe(true);
    expect(disk.map.has('/games/foo/other.ini')).toBe(true);

    const result = await revertRecipe('r1', deps);

    expect(result).toEqual({ ok: true });
    // Both files did not exist pre-apply (base64:null in the backup) → revert deletes them.
    expect(disk.map.has('/games/foo/options.ini')).toBe(false);
    expect(disk.map.has('/games/foo/other.ini')).toBe(false);
    const journalRaw = JSON.parse(disk.map.get('/u/loadkit/apply-journal.json')!.toString()) as JournalRecord[];
    expect(journalRaw).toEqual([]);
  });

  it('restores pre-existing bytes (not delete) when the file existed before apply', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [configStep()] }), facts, deps);
    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('VSync=0\n');

    await revertRecipe('r1', deps);

    expect(disk.map.get('/games/foo/options.ini')!.toString()).toBe('VSync=1\n');
  });

  it('hasRevertRecord follows the journal: true once applied, false once reverted', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    expect(hasRevertRecord(deps.journal, 'r1', 'g1')).toBe(false);
    await applyRecipe(recipe(), facts, deps);
    expect(hasRevertRecord(deps.journal, 'r1', 'g1')).toBe(true);
    expect(hasRevertRecord(deps.journal, 'r1', 'other-game')).toBe(false);
    expect(hasJournalRecord(deps.journal, 'r1', 'other-game')).toBe(false);
    // Stopped halfway: nothing to revert, but its files are there.
    const [done] = readJournal(deps.journal);
    upsertJournal(deps.journal, { ...done, recovery: { temporaryPaths: [], directoryPaths: [], attemptBackups: [] } });
    expect(hasRevertRecord(deps.journal, 'r1', 'g1')).toBe(false);
    expect(hasJournalRecord(deps.journal, 'r1', 'g1')).toBe(true);
    upsertJournal(deps.journal, done);
    await revertRecipe('r1', deps);
    expect(hasRevertRecord(deps.journal, 'r1', 'g1')).toBe(false);
  });

  it('returns ok:false and touches nothing when there is no journal record for that recipeId', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const result = await revertRecipe('does-not-exist', deps);
    expect(result).toEqual({ ok: false });
    expect(disk.calls.writeFile).toHaveLength(0);
    expect(disk.calls.deleteFile).toHaveLength(0);
  });

  it('keeps the original undo point and adds backups for new outputs when a repaired recipe changed upstream', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [configStep()] }), facts, deps);
    // Simulate Steam Verify, then an upstream recipe revision that writes one additional file.
    disk.map.set('/games/foo/options.ini', Buffer.from('VSync=1\n'));
    await applyRecipe(recipe({ steps: [configStep(), configStep2()] }), facts, deps);
    await revertRecipe('r1', deps);
    expect(disk.map.get('/games/foo/options.ini')?.toString()).toBe('VSync=1\n');
    expect(disk.map.has('/games/foo/other.ini')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('recipeApplyStatus', () => {
  const statusDeps = (disk: ReturnType<typeof fakeDisk>, overrides: Record<string, unknown> = {}) => ({
    ...makeDeps(disk),
    facts,
    archiveManifest: async () => null,
    ...overrides,
  });

  it('reports not installed for a fresh config recipe whose desired edit is absent', async () => {
    const disk = fakeDisk();
    await expect(recipeApplyStatus(recipe(), statusDeps(disk))).resolves.toMatchObject({
      applied: false,
      installState: 'not-installed',
      removedSinceApplied: false,
      updatedUpstream: false,
    });
  });

  it('recognizes the desired config edit from disk even without a journal record', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=0\n' });
    await expect(recipeApplyStatus(recipe(), statusDeps(disk))).resolves.toMatchObject({
      applied: true,
      installState: 'installed',
      removedSinceApplied: false,
    });
  });

  // The game owns its config and rewrites it in its own formatting. Comparing text against the
  // engine's own rendering read "not installed" and rewrote the file on every launch.
  it('recognizes a JSON edit by its value, whatever the file formatting', async () => {
    const rec = recipe({ steps: [configStep({ configFile: 'settings.json', configFormat: 'json', configKey: 'video.vsync', configValue: '0' })] });
    const compact = fakeDisk({ '/games/foo/settings.json': '{"audio":{"volume":3},"video":{"fov":90,"vsync":"0"}}' });
    await expect(recipeApplyStatus(rec, statusDeps(compact))).resolves.toMatchObject({ installState: 'installed' });
    const wrong = fakeDisk({ '/games/foo/settings.json': '{"video":{"vsync":"1"}}' });
    await expect(recipeApplyStatus(rec, statusDeps(wrong))).resolves.toMatchObject({ installState: 'not-installed' });
  });

  it('recognizes an INI edit by its value, whatever the spacing or final newline', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'Resolution=1280x800\nVSync = 0' });
    await expect(recipeApplyStatus(recipe(), statusDeps(disk))).resolves.toMatchObject({ installState: 'installed' });
  });

  it('reports installed right after apply', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe();
    await applyRecipe(rec, facts, deps);
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({
      applied: true,
      installState: 'installed',
      removedSinceApplied: false,
      updatedUpstream: false,
    });
  });

  it('reports removed since applied when Steam Verify removes an applied file', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe();
    await applyRecipe(rec, facts, deps);
    disk.map.delete('/games/foo/options.ini');
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({
      applied: false,
      installState: 'not-installed',
      removedSinceApplied: true,
    });
  });

  it('reports a partly installed multi-file recipe', async () => {
    const disk = fakeDisk({ '/games/foo/options.ini': 'VSync=0\n' });
    const rec = recipe({ steps: [configStep(), configStep2()] });
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({
      applied: false,
      installState: 'partial',
      removedSinceApplied: false,
    });
  });

  it('reports unknown when a recipe has only hand-applied steps', async () => {
    const disk = fakeDisk();
    const rec = recipe({ steps: [manualStep()] });
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({
      applied: false,
      installState: 'unknown',
      removedSinceApplied: false,
    });
  });

  it('says a recipe is automatable only when the engine can execute every step', async () => {
    const disk = fakeDisk();
    await expect(recipeApplyStatus(recipe(), statusDeps(disk))).resolves.toMatchObject({ automatable: true });
    await expect(recipeApplyStatus(recipe({ steps: [configStep(), manualStep()] }), statusDeps(disk)))
      .resolves.toMatchObject({ automatable: false });
    await expect(recipeApplyStatus(recipe({ steps: [configStep({ configFormat: 'xml' })] }), statusDeps(disk)))
      .resolves.toMatchObject({ automatable: false });
  });

  // Whether a JSON edit is executable depends on the file on disk, so only main can answer it.
  it('is not automatable when an existing JSON config cannot be parsed', async () => {
    const disk = fakeDisk({ '/games/foo/settings.json': '{ not json' });
    const rec = recipe({ steps: [configStep({ configFile: 'settings.json', configFormat: 'json' })] });
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({ automatable: false });
  });

  // An archive + XML recipe used to auto-apply, read "Installed", and never prompt for the XML step.
  it('never reports installed while a step still needs a person', async () => {
    const disk = fakeDisk();
    const rec = recipe({ steps: [configStep(), configStep2({ configFormat: 'xml' })] });
    await applyRecipe(rec, facts, makeDeps(disk));
    await expect(recipeApplyStatus(rec, statusDeps(disk))).resolves.toMatchObject({
      applied: false, installState: 'partial', removedSinceApplied: false, automatable: false,
    });
  });

  it('reports updatedUpstream:true when a step action field changes after apply', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [configStep({ configValue: '0' })] });
    await applyRecipe(rec, facts, deps);

    const changedRec = recipe({ steps: [configStep({ configValue: '1' })] });
    await expect(recipeApplyStatus(changedRec, statusDeps(disk))).resolves.toMatchObject({ updatedUpstream: true });
  });

  it('reports updatedUpstream:false when only prose (introText) changes, steps untouched', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ introText: 'Original prose.' });
    await applyRecipe(rec, facts, deps);

    const proseChangedRec = recipe({ introText: 'Totally different prose, same steps.' });
    await expect(recipeApplyStatus(proseChangedRec, statusDeps(disk))).resolves.toMatchObject({ updatedUpstream: false });
  });

  it('checks an artifact by its expected sha rather than journal presence', async () => {
    const disk = fakeDisk({ '/games/foo/plugins/fixup.dll': 'verified-bytes' });
    const rec = recipe({ steps: [artifactStep()] });
    const deps = statusDeps(disk, { sha256: () => 'abcdef01' });
    await expect(recipeApplyStatus(rec, deps)).resolves.toMatchObject({ installState: 'installed', applied: true });
  });

  it('checks every archive file supplied by the cached verified manifest', async () => {
    const disk = fakeDisk({ '/games/foo/a.dll': 'a', '/games/foo/b.ini': 'wrong' });
    const manifest: AppliedOutput[] = [
      { path: '/games/foo/a.dll', size: 1, sha256: createHash('sha256').update('a').digest('hex') },
      { path: '/games/foo/b.ini', size: 1, sha256: createHash('sha256').update('b').digest('hex') },
    ];
    const rec = recipe({ steps: [archiveStep()] });
    await expect(recipeApplyStatus(rec, statusDeps(disk, {
      sha256: (b: Buffer) => createHash('sha256').update(b).digest('hex'),
      archiveManifest: async () => manifest,
    }))).resolves.toMatchObject({ installState: 'partial', applied: false });
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// archive steps — the all-or-nothing guarantee across a step whose footprint is unknowable
// until the archive has been downloaded. Spec: the loadkit patches and mods
// design notes, and the "verified-archive extraction" ticket.
// ─────────────────────────────────────────────────────────────────────────────────────────────

function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const body = deflateRawSync(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(body.length, 18); lfh.writeUInt32LE(e.data.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    locals.push(lfh, name, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    centrals.push(cd, name);
    offset += lfh.length + name.length + body.length;
  }
  const localBuf = Buffer.concat(locals); const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(localBuf.length, 16);
  return Buffer.concat([localBuf, cdBuf, eocd]);
}

const MP_ZIP = buildZip([
  { name: 'dinput8.dll', data: Buffer.from('MZ-marker') },
  { name: 'MarkerPatch.ini', data: Buffer.from('CheckLAAPatch = 0\n') },
]);
const MP_SHA = createHash('sha256').update(MP_ZIP).digest('hex');

const archiveStep = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'archive',
  artifact: { name: 'MarkerPatch', originUrl: 'https://origin.example/mp.zip', sha256: MP_SHA },
  ...overrides,
});

/** The fake disk's shared `sha256` returns a fixed value for the artifact tests; an archive needs
 *  a real digest, and a real fetch of the zip bytes. */
function archiveDisk(files: Record<string, string> = {}) {
  const disk = fakeDisk(files);
  disk.fetch = vi.fn(async (url: string) => ({
    ok: true, status: 200, url,
    arrayBuffer: async () => MP_ZIP.buffer.slice(MP_ZIP.byteOffset, MP_ZIP.byteOffset + MP_ZIP.length) as ArrayBuffer,
  }));
  disk.sha256 = vi.fn((b: Buffer) => createHash('sha256').update(b).digest('hex'));
  return disk;
}

describe('applyRecipe — archive steps', () => {
  it('extracts the archive into the install dir and journals it', async () => {
    const disk = archiveDisk();
    const deps = makeDeps(disk);
    const result = await applyRecipe(recipe({ steps: [archiveStep()] }), facts, deps);
    expect(result.ok).toBe(true);
    expect(disk.map.get('/games/foo/dinput8.dll')!.toString()).toBe('MZ-marker');
    expect(disk.map.get('/games/foo/MarkerPatch.ini')!.toString()).toBe('CheckLAAPatch = 0\n');
  });

  it('uses the journaled output manifest after apply instead of downloading the archive again', async () => {
    const disk = archiveDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [archiveStep()] });
    await applyRecipe(rec, facts, deps);
    const archiveManifest = vi.fn(async () => { throw new Error('offline'); });
    await expect(recipeApplyStatus(rec, { ...deps, facts, archiveManifest })).resolves.toMatchObject({
      installState: 'installed', applied: true,
    });
    expect(archiveManifest).not.toHaveBeenCalled();
  });

  // The journal records the config file's hash as an output too. When the game rewrote its own
  // config, the archive check used to count that file, flip to "Removed since applied", and prompt
  // on every launch even though both the archive and the edit were still in place.
  it('judges an archive only by the files it wrote, not a config edit in the same folder', async () => {
    const disk = archiveDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [archiveStep(), configStep()] });
    expect((await applyRecipe(rec, facts, deps)).ok).toBe(true);
    disk.map.set('/games/foo/options.ini', Buffer.from('Resolution=1280x800\nVSync=0\n'));
    await expect(recipeApplyStatus(rec, { ...deps, facts, archiveManifest: async () => null })).resolves.toMatchObject({
      installState: 'installed', removedSinceApplied: false,
    });
  });

  // Status runs for every recipe on every Play press, so it must never download. With no cached
  // footprint and no journal record Loadkit has never installed this archive: not-installed, which
  // lets the first automatic apply run (it backs up anything it overwrites).
  it('treats a never-applied archive with no cached footprint as not installed, without downloading', async () => {
    const disk = archiveDisk();
    const rec = recipe({ steps: [archiveStep()] });
    await expect(recipeApplyStatus(rec, { ...makeDeps(disk), facts, archiveManifest: async () => null })).resolves.toMatchObject({
      installState: 'not-installed', applied: false, removedSinceApplied: false,
    });
    expect(disk.fetch).not.toHaveBeenCalled();
  });

  // Applied before, but the catalog now points at a different archive whose files are unknown
  // without downloading it: there is no honest answer, so unknown.
  it('reports unknown when an applied archive changed upstream and its new footprint is not cached', async () => {
    const disk = archiveDisk();
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [archiveStep()] }), facts, deps);
    disk.fetch.mockClear();
    const updated = recipe({ steps: [archiveStep({ artifact: { name: 'MarkerPatch', originUrl: 'https://origin.example/mp2.zip', sha256: 'f'.repeat(64) } })] });
    await expect(recipeApplyStatus(updated, { ...deps, facts, archiveManifest: async () => null })).resolves.toMatchObject({
      installState: 'unknown', updatedUpstream: true,
    });
    expect(disk.fetch).not.toHaveBeenCalled();
  });

  it('archiveFootprints gives each archive the files it wrote, never a config file another step owns', async () => {
    const disk = archiveDisk({ '/games/foo/options.ini': 'VSync=1\n' });
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [archiveStep(), configStep()] }), facts, deps);
    const [record] = readJournal(deps.journal);
    const footprints = archiveFootprints(record);
    expect(footprints).toHaveLength(1);
    expect(footprints[0].change.artifact.sha256).toBe(MP_SHA);
    expect(footprints[0].outputs.map((o) => o.path).sort()).toEqual(['/games/foo/MarkerPatch.ini', '/games/foo/dinput8.dll']);
  });

  it('revert removes every file the archive created', async () => {
    const disk = archiveDisk();
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [archiveStep()] }), facts, deps);
    expect(disk.map.has('/games/foo/dinput8.dll')).toBe(true);

    await revertRecipe('r1', deps);
    expect(disk.map.has('/games/foo/dinput8.dll')).toBe(false);
    expect(disk.map.has('/games/foo/MarkerPatch.ini')).toBe(false);
  });

  it('revert restores a file the archive OVERWROTE, byte-identical', async () => {
    const disk = archiveDisk({ '/games/foo/MarkerPatch.ini': 'MY OWN SETTINGS' });
    const deps = makeDeps(disk);
    await applyRecipe(recipe({ steps: [archiveStep()] }), facts, deps);
    expect(disk.map.get('/games/foo/MarkerPatch.ini')!.toString()).toBe('CheckLAAPatch = 0\n');

    await revertRecipe('r1', deps);
    expect(disk.map.get('/games/foo/MarkerPatch.ini')!.toString()).toBe('MY OWN SETTINGS');
  });

  // THE atomicity case this whole design exists for. An archive extracts many files, and its
  // footprint is not known until it is downloaded — so a failure in a LATER step must still undo
  // every one of them. Without the backup callback, these files would be stranded on disk while
  // applyRecipe reported failure.
  it('a failure in a LATER step rolls back the whole extraction', async () => {
    const disk = archiveDisk({ '/games/foo/MarkerPatch.ini': 'ORIGINAL' });
    let calls = 0;
    const deps = makeDeps(disk, {
      // The archive fetch succeeds; the second (artifact) step's fetch throws.
      fetch: vi.fn(async (url: string) => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: true, status: 200, url,
            arrayBuffer: async () => MP_ZIP.buffer.slice(MP_ZIP.byteOffset, MP_ZIP.byteOffset + MP_ZIP.length) as ArrayBuffer,
          };
        }
        throw new Error('network died');
      }),
      sha256: vi.fn((b: Buffer) => createHash('sha256').update(b).digest('hex')),
    });

    const result = await applyRecipe(
      recipe({ steps: [archiveStep(), artifactStep()] }), facts, deps,
    );
    expect(result.ok).toBe(false);

    // Created file removed, overwritten file restored to its ORIGINAL bytes.
    expect(disk.map.has('/games/foo/dinput8.dll')).toBe(false);
    expect(disk.map.get('/games/foo/MarkerPatch.ini')!.toString()).toBe('ORIGINAL');
  });

  it('a refused archive dest aborts before anything is fetched or written', async () => {
    const disk = archiveDisk();
    const deps = makeDeps(disk);
    const result = await applyRecipe(
      recipe({ steps: [archiveStep({ artifactDest: '../../etc' })] }), facts, deps,
    );
    expect(result.ok).toBe(false);
    expect(disk.fetch).not.toHaveBeenCalled();
    expect(disk.map.has('/games/foo/dinput8.dll')).toBe(false);
  });

  it('a sha256 mismatch leaves the install dir untouched', async () => {
    const disk = archiveDisk({ '/games/foo/MarkerPatch.ini': 'ORIGINAL' });
    const deps = makeDeps(disk, { sha256: vi.fn(() => 'not-the-right-hash') });
    const result = await applyRecipe(recipe({ steps: [archiveStep()] }), facts, deps);
    expect(result.ok).toBe(false);
    expect(disk.map.has('/games/foo/dinput8.dll')).toBe(false);
    expect(disk.map.get('/games/foo/MarkerPatch.ini')!.toString()).toBe('ORIGINAL');
  });
});


describe('pruneEmptyDirs — the directories an archive apply created', () => {
  const GAME = '/games/Dead Space 2';

  it('removes the emptied tree innermost-first, and never the install dir itself', () => {
    // The real Dead Space 2 / MarkerPatch shape: revert restored every file byte-identically but
    // left achievements/img and achievements/txt behind as empty directories (Steam Machine,
    // 2026-09-08).
    const removed: string[] = [];
    pruneEmptyDirs(
      [`${GAME}/achievements/img/0.png`, `${GAME}/achievements/txt/en.txt`, `${GAME}/dinput8.dll`],
      [GAME],
      (p) => removed.push(p),
    );
    expect(removed).toContain(`${GAME}/achievements/img`);
    expect(removed).toContain(`${GAME}/achievements/txt`);
    expect(removed).toContain(`${GAME}/achievements`);
    // A child is always offered before its parent, so the parent is empty by the time it is tried.
    expect(removed.indexOf(`${GAME}/achievements/img`)).toBeLessThan(removed.indexOf(`${GAME}/achievements`));
    // The install directory is the boundary and is NEVER removed.
    expect(removed).not.toContain(GAME);
    expect(removed.every((p) => p.startsWith(`${GAME}/`))).toBe(true);
  });

  it('never walks above the install dir, even for a path outside it', () => {
    const removed: string[] = [];
    pruneEmptyDirs(['/etc/cron.d/evil'], [GAME], (p) => removed.push(p));
    expect(removed).toEqual([]);
  });

  it('prunes nothing when the record had no archive change (no boundary to stop at)', () => {
    const removed: string[] = [];
    pruneEmptyDirs([`${GAME}/plugins/x.dll`], [], (p) => removed.push(p));
    expect(removed).toEqual([]);
  });

  it('offers each directory once even when many files shared it', () => {
    const removed: string[] = [];
    pruneEmptyDirs(
      [`${GAME}/a/1.png`, `${GAME}/a/2.png`, `${GAME}/a/3.png`],
      [GAME],
      (p) => removed.push(p),
    );
    expect(removed.filter((p) => p === `${GAME}/a`)).toHaveLength(1);
  });
});

it('status and revert target only the selected store copy', async () => {
  const disk = fakeDisk();
  const steam = makeDeps(disk, { gameKey: 'steam:123' });
  const epic = makeDeps(disk, { gameKey: 'epic:Game' });
  const rec = recipe({ steps: [configStep()] });
  disk.map.set('/games/steam/options.ini', Buffer.from('VSync=1\n'));
  disk.map.set('/games/epic/options.ini', Buffer.from('VSync=2\n'));
  await applyRecipe(rec, { installDir: '/games/steam' }, steam);
  expect((await recipeApplyStatus(rec, { ...epic, facts: { installDir: '/games/epic' }, archiveManifest: async () => null })).applied).toBe(false);
  expect(await revertRecipe(rec.id, epic)).toEqual({ ok: false });
  await applyRecipe(rec, { installDir: '/games/epic' }, epic);
  expect((await recipeApplyStatus(rec, { ...steam, facts: { installDir: '/games/steam' }, archiveManifest: async () => null })).applied).toBe(true);
  await revertRecipe(rec.id, steam);
  expect(disk.map.get('/games/steam/options.ini')?.toString()).toBe('VSync=1\n');
  expect(disk.map.get('/games/epic/options.ini')?.toString()).toContain('VSync=0');
  expect((await recipeApplyStatus(rec, { ...epic, facts: { installDir: '/games/epic' }, archiveManifest: async () => null })).applied).toBe(true);
  await revertRecipe(rec.id, epic);
  expect(disk.map.get('/games/epic/options.ini')?.toString()).toBe('VSync=2\n');
});
