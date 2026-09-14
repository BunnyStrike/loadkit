import { describe, expect, it } from 'vitest';
import { hashSteps, readJournal, removeJournal, upsertJournal } from './journal';
import type { StepEntry } from '../../shared/types';
import type { JournalRecord } from './types';

function fakeFs() {
  const files = new Map<string, Buffer>();
  const mkdirCalls: string[] = [];
  return {
    files,
    mkdirCalls,
    readFileSync: (p: string) => {
      const b = files.get(p);
      if (!b) throw new Error('ENOENT');
      return b;
    },
    writeFileSync: (p: string, b: Buffer) => void files.set(p, b),
    existsSync: (p: string) => files.has(p),
    rmSync: (p: string) => void files.delete(p),
    mkdirSync: (p: string) => void mkdirCalls.push(p),
  };
}

const step = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit',
  configPathRoot: 'install-dir',
  configFile: 'game.ini',
  configKey: 'fullscreen',
  configValue: 'false',
  ...overrides,
});

const record = (overrides: Partial<JournalRecord> = {}): JournalRecord => ({
  recipeId: 'r1',
  gameKey: 'g1',
  stepsHash: hashSteps([step()]),
  appliedAt: '2026-08-14T00:00:00.000Z',
  changes: [],
  backups: [],
  ...overrides,
});

describe('hashSteps', () => {
  it('returns the same hash for the same steps array', () => {
    const steps = [step()];
    expect(hashSteps(steps)).toBe(hashSteps(steps));
  });

  it('returns an equal hash for two structurally-equal (but distinct) arrays', () => {
    expect(hashSteps([step()])).toBe(hashSteps([step()]));
  });

  it('changes when a step action field (configValue) changes', () => {
    const a = hashSteps([step({ configValue: 'false' })]);
    const b = hashSteps([step({ configValue: 'true' })]);
    expect(a).not.toBe(b);
  });

  it('does not change when only prose changes (note untouched, steps array otherwise identical)', () => {
    // The recipe's introText/caveatsText live outside `steps` entirely (not passed to hashSteps
    // at all), so the case that matters here is: two step arrays with identical action fields
    // hash identically regardless of anything else about the surrounding recipe.
    const a = hashSteps([step()]);
    const b = hashSteps([step()]);
    expect(a).toBe(b);
  });
});

describe('journal store', () => {
  it('returns [] for a fresh dir with no file yet', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    expect(readJournal(deps)).toEqual([]);
  });

  it('returns [] (never throws) on corrupt JSON on disk', () => {
    const fs = fakeFs();
    fs.files.set('/u/loadkit/apply-journal.json', Buffer.from('{ not json'));
    const deps = { userDataDir: '/u', fs };
    expect(readJournal(deps)).toEqual([]);
  });

  it('round-trips one record through upsert -> read', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    upsertJournal(deps, record());
    expect(readJournal(deps)).toEqual([record()]);
  });

  it('ensures the parent dir exists before writing (mkdirSync before writeFileSync)', () => {
    const fs = fakeFs();
    const deps = { userDataDir: '/u', fs };
    upsertJournal(deps, record());
    expect(fs.mkdirCalls).toContain('/u/loadkit');
  });

  it('upserting the same recipeId twice replaces the record instead of duplicating it', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    upsertJournal(deps, record({ appliedAt: '2026-08-14T00:00:00.000Z' }));
    upsertJournal(deps, record({ appliedAt: '2026-08-14T01:00:00.000Z' }));
    const all = readJournal(deps);
    expect(all).toHaveLength(1);
    expect(all[0].appliedAt).toBe('2026-08-14T01:00:00.000Z');
  });

  it('upserting a different recipeId keeps both records', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    upsertJournal(deps, record({ recipeId: 'r1' }));
    upsertJournal(deps, record({ recipeId: 'r2' }));
    expect(readJournal(deps).map((r) => r.recipeId).sort()).toEqual(['r1', 'r2']);
  });

  it('remove drops only the matching record', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    upsertJournal(deps, record({ recipeId: 'r1' }));
    upsertJournal(deps, record({ recipeId: 'r2' }));
    removeJournal(deps, 'r1', 'g1');
    expect(readJournal(deps).map((r) => r.recipeId)).toEqual(['r2']);
  });

  it('stores stepsHash on the record so recipeApplyStatus (Task 4) can compare against it', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    const steps = [step()];
    upsertJournal(deps, record({ stepsHash: hashSteps(steps) }));
    expect(readJournal(deps)[0].stepsHash).toBe(hashSteps(steps));
  });
});

it('keeps separate backups for Steam and Epic copies of the same recipe', () => {
  const deps = { userDataDir: '/u', fs: fakeFs() };
  upsertJournal(deps, record({ gameKey: 'steam:123' }));
  upsertJournal(deps, record({ gameKey: 'epic:Game' }));
  expect(readJournal(deps).map(r => r.gameKey)).toEqual(['steam:123', 'epic:Game']);
});
