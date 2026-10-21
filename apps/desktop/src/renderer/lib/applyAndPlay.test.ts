import { describe, it, expect, vi } from 'vitest';
import type { RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { applyAllThenLaunch, canApplyAll } from './applyAndPlay';

const recipe = (id: string, title = `Recipe ${id}`): RecipeEntry => ({
  id, title, category: 'fix', riskClass: 'standard',
  steps: [], appliesTo: [], provenance: [], verifiedOn: [],
});
const status = (automatable: boolean): RecipeApplyStatus => ({
  applied: false, installState: 'not-installed', removedSinceApplied: false, updatedUpstream: false, automatable,
});

describe('canApplyAll', () => {
  it('is true only when every status is automatable', () => {
    expect(canApplyAll([status(true), status(true)])).toBe(true);
    expect(canApplyAll([status(true), status(false)])).toBe(false);
  });
  it('is false for nothing to apply', () => { expect(canApplyAll([])).toBe(false); });
});

describe('applyAllThenLaunch', () => {
  it('applies all, launches once, no notice', async () => {
    const apply = vi.fn(async () => ({ ok: true }));
    const launch = vi.fn(async () => {});
    const out = await applyAllThenLaunch({ apply, launch }, [recipe('a'), recipe('b')]);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(launch).toHaveBeenCalledOnce();
    expect(out.notice).toBeUndefined();
  });

  it('keeps going after a failure, still launches, and names the failed fix', async () => {
    const apply = vi.fn(async (r: RecipeEntry) => (r.id === 'b' ? { ok: false } : { ok: true }));
    const launch = vi.fn(async () => {});
    const out = await applyAllThenLaunch({ apply, launch }, [recipe('a'), recipe('b', 'Skip intros'), recipe('c')]);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(launch).toHaveBeenCalledOnce();
    expect(out.notice).toContain('Skip intros');
    expect(out.notice).not.toContain('Recipe a');
  });

  it('treats a throwing apply as a failure', async () => {
    const apply = vi.fn(async (r: RecipeEntry) => { if (r.id === 'a') throw new Error('boom'); return { ok: true }; });
    const launch = vi.fn(async () => {});
    const out = await applyAllThenLaunch({ apply, launch }, [recipe('a', 'Alpha'), recipe('b')]);
    expect(launch).toHaveBeenCalledOnce();
    expect(out.notice).toContain('Alpha');
  });

  it('applies strictly one after another', async () => {
    const events: string[] = [];
    let release!: () => void;
    const apply = vi.fn((r: RecipeEntry) => {
      events.push(`start ${r.id}`);
      if (r.id === 'a') return new Promise<{ ok: boolean }>((res) => { release = () => { events.push('end a'); res({ ok: true }); }; });
      events.push(`end ${r.id}`);
      return Promise.resolve({ ok: true });
    });
    const done = applyAllThenLaunch({ apply, launch: async () => {} }, [recipe('a'), recipe('b')]);
    await Promise.resolve(); await Promise.resolve();
    expect(events).toEqual(['start a']);
    release();
    await done;
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
  });
});
