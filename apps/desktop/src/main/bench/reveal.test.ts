import { describe, expect, it } from 'vitest';
import { createRevealSlot } from './reveal';
import type { BenchmarkOutcome, BenchmarkStartResult } from '../../shared/bench-types';

const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [] };
const ran: BenchmarkStartResult = { status: 'ran', unverified: false, outcome };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('createRevealSlot', () => {
  it('has nothing to reveal until a run is tracked', async () => {
    expect(await createRevealSlot().take()).toBeNull();
  });

  it('hands a finished run to the next window exactly once', async () => {
    const slot = createRevealSlot();
    slot.track('elden-ring', 'Elden Ring', Promise.resolve(ran));
    expect(await slot.take()).toEqual({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome, unverified: false });
    expect(await slot.take()).toBeNull();
  });

  // The recreated window mounts before run.ts has read the status file, so its ask arrives first.
  it('waits for a run still being read when the window asks', async () => {
    const slot = createRevealSlot();
    const d = deferred<BenchmarkStartResult>();
    slot.track('elden-ring', 'Elden Ring', d.promise);
    const taken = slot.take();
    d.resolve({ ...ran, unverified: true });
    expect(await taken).toMatchObject({ gameSlug: 'elden-ring', unverified: true });
  });

  it('reveals nothing for a start that was refused (its own window got the answer)', async () => {
    const slot = createRevealSlot();
    slot.track('elden-ring', 'Elden Ring', Promise.resolve({ status: 'refused', reason: 'session-mode', detail: 'switch to Game Mode' }));
    expect(await slot.take()).toBeNull();
  });

  it('reveals nothing for a start that rejected', async () => {
    const slot = createRevealSlot();
    const d = deferred<BenchmarkStartResult>();
    slot.track('elden-ring', 'Elden Ring', d.promise);
    d.reject(new Error('ipc gone'));
    expect(await slot.take()).toBeNull();
  });

  it('a newer run replaces an older one, and the older one settling never clears it', async () => {
    const slot = createRevealSlot();
    const old = deferred<BenchmarkStartResult>();
    slot.track('hades-ii', 'Hades II', old.promise);
    slot.track('elden-ring', 'Elden Ring', Promise.resolve(ran));
    old.resolve({ status: 'in-progress' });
    await old.promise;
    expect(await slot.take()).toMatchObject({ gameSlug: 'elden-ring' });
  });

  // Review finding: a second press answered "in progress" used to clear the slot, and the
  // running benchmark came back to Home instead of its result.
  it('a start that does not run never displaces the run already tracked', async () => {
    const slot = createRevealSlot();
    const running = deferred<BenchmarkStartResult>();
    slot.track('elden-ring', 'Elden Ring', running.promise);
    const second = Promise.resolve<BenchmarkStartResult>({ status: 'in-progress' });
    slot.track('elden-ring', 'Elden Ring', second);
    await second;
    await Promise.resolve();
    const taken = slot.take();
    running.resolve(ran);
    expect(await taken).toMatchObject({ gameSlug: 'elden-ring', outcome });
  });
});
