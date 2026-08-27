import { describe, expect, it, vi } from 'vitest';
import { planRecipe, applyRecipe, revertRecipe, recipeApplyStatus, type ApplyDeps } from './index';
import { hashSteps } from './journal';
import type { RecipeEntry, StepEntry } from '../../shared/types';
import type { MachineFacts, JournalRecord } from './types';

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
    sha256: vi.fn(() => 'abcdef01'),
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

  it('returns ok:false and touches nothing when there is no journal record for that recipeId', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const result = await revertRecipe('does-not-exist', deps);
    expect(result).toEqual({ ok: false });
    expect(disk.calls.writeFile).toHaveLength(0);
    expect(disk.calls.deleteFile).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('recipeApplyStatus', () => {
  it('reports not applied for a fresh recipe with no journal record', () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    expect(recipeApplyStatus(recipe(), deps)).toEqual({ applied: false, updatedUpstream: false });
  });

  it('reports applied:true, updatedUpstream:false right after apply', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe();
    await applyRecipe(rec, facts, deps);
    expect(recipeApplyStatus(rec, deps)).toEqual({ applied: true, updatedUpstream: false });
  });

  it('reports updatedUpstream:true when a step action field changes after apply', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ steps: [configStep({ configValue: '0' })] });
    await applyRecipe(rec, facts, deps);

    const changedRec = recipe({ steps: [configStep({ configValue: '1' })] });
    expect(recipeApplyStatus(changedRec, deps)).toEqual({ applied: true, updatedUpstream: true });
  });

  it('reports updatedUpstream:false when only prose (introText) changes, steps untouched', async () => {
    const disk = fakeDisk();
    const deps = makeDeps(disk);
    const rec = recipe({ introText: 'Original prose.' });
    await applyRecipe(rec, facts, deps);

    const proseChangedRec = recipe({ introText: 'Totally different prose, same steps.' });
    expect(recipeApplyStatus(proseChangedRec, deps)).toEqual({ applied: true, updatedUpstream: false });
  });
});
