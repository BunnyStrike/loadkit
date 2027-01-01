import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  startBenchmark, reattach, intentFilePath, uniqueStatusPath, toRunIntent, isPersistableIntent,
  lastResultFilePath, toPersistedResult, isPersistableResult, isRunInProgress,
} from './run';
import type { RunDeps, ReattachDeps, RigbenchChild, RunIntent, PersistedResult } from './run';
import type { BenchmarkTarget, BenchmarkOutcome } from '../../shared/bench-types';
import type { StatusSnapshot } from './status';

const target: BenchmarkTarget = {
  id: 't1',
  gameSlug: 'alien-isolation',
  rigbenchRecipeId: 'alien-isolation',
  recipeBody: '{}',
  appliesTo: ['steam-deck-lcd'],
  requiresSession: 'any',
  buildMismatchPolicy: 'warn',
};

const STATUS_DIR = '/home/deck/loadkit/bench/status';
// fakeDeps' default randomId always returns 'r0', so this is the deterministic default status path.
const STATUS_PATH = uniqueStatusPath(STATUS_DIR, 'r0');
// fakeDeps' default `now` returns this (ms) — TERMINAL_SUCCESS's run_id trailing timestamp below is
// chosen to agree with it, since looksLikeThisRun (fix round 2) now cross-checks the two.
const NOW_MS = 1_000_000;

/** A fake spawned child: a real EventEmitter (so `.on('exit'|'error', ...)` / `.emit(...)` behave
 *  exactly like node's ChildProcess) plus the pid/unref surface RigbenchChild declares.
 *  `pid: null` (as opposed to omitted/undefined, which triggers the default) means "this fake child
 *  reports no pid at all" — used by the tests that need a child indistinguishable from a spawn
 *  whose ChildProcess.pid comes back undefined. */
function fakeChild(pid: number | null = 4242): RigbenchChild & { emit: EventEmitter['emit'] } {
  const ee = new EventEmitter() as unknown as RigbenchChild & EventEmitter;
  if (pid !== null) ee.pid = pid;
  ee.unref = vi.fn();
  return ee;
}

// 1000s * 1000 = 1,000,000ms = NOW_MS — inside looksLikeThisRun's tolerance of the default startedAt.
const TERMINAL_SUCCESS: StatusSnapshot = {
  runId: 'alien-isolation-1000',
  phase: 'done',
  terminal: true,
  ok: true,
  events: [
    { at: 't1', kind: 'pass_imported', detail: 'bundle-1' },
    { at: 't2', kind: 'bundle_sealed', detail: 'h'.repeat(64) },
  ],
};

// Same shape as TERMINAL_SUCCESS but for a DIFFERENT game's invocation — used to prove a stale/
// foreign snapshot is never trusted, no matter how it ended up at the path we read.
const FOREIGN_TERMINAL_SUCCESS: StatusSnapshot = {
  ...TERMINAL_SUCCESS,
  runId: 'some-other-game-1699999999',
};

// Same recipe as TERMINAL_SUCCESS, but a run_id timestamp far outside the tolerance window — used
// to prove the run_id-timestamp cross-check (fix round 2) is a genuinely independent defense: the
// recipe-id PREFIX still matches (it's the same game), but the timestamp doesn't, which is exactly
// the "previous run of the same game" scenario the prefix-only check couldn't catch.
const SAME_RECIPE_STALE_TIMESTAMP: StatusSnapshot = {
  ...TERMINAL_SUCCESS,
  runId: 'alien-isolation-1', // 1s * 1000 = 1000ms — nowhere near NOW_MS
};

// startBenchmark now refuses to spawn an argv missing any of REQUIRED_GAMERUN_FLAGS (fix round 1,
// Important 2 — the guard that catches a wiring edit in main/index.ts, the one untested file, which
// is exactly where the original missing-`--ladder` defect lived). So the fixtures below have to
// produce COMPLETE argvs, the way production's buildGamerunArgs does; a fixture that could never be
// spawned in reality is not a fixture worth testing the spawn path with. `MEASURED_EVIDENCE` /
// `WARMUP_EVIDENCE` are deliberately different directories and different sqlite files — that
// separation is now a precondition of running a warm-up at all, not a comment in the wiring.
const MEASURED_EVIDENCE = { bundles: '/home/deck/loadkit/bench/bundles', store: '/home/deck/loadkit/bench/index.sqlite' };
const WARMUP_EVIDENCE = { bundles: '/home/deck/loadkit/bench/warmup-bundles', store: '/home/deck/loadkit/bench/warmup-index.sqlite' };

/** A complete, spawnable argv — every REQUIRED_GAMERUN_FLAG present — plus whatever `extra` a test
 *  needs to bend. Mirrors buildGamerunArgs's output shape without importing it, so a test that
 *  breaks one flag is unambiguous about which flag it broke. */
function argv(statusPath: string, opts: { cacheWarmed?: boolean; evidence?: { bundles: string; store: string } } = {}): string[] {
  const evidence = opts.evidence ?? MEASURED_EVIDENCE;
  return [
    'gamerun',
    '--game', 'alien-isolation',
    '--status-file', statusPath,
    '--recipes', '/home/deck/loadkit/bench/recipes/alien-isolation',
    '--ladder', '/home/deck/loadkit/bench/ladders/alien-isolation.yaml',
    '--bundles', evidence.bundles,
    '--store', evidence.store,
    ...(opts.cacheWarmed ? ['--cache-warmed'] : []),
  ];
}

function fakeDeps(over: Partial<RunDeps> = {}): RunDeps {
  return {
    destroyWindow: vi.fn(),
    createWindow: vi.fn(),
    spawn: vi.fn(() => fakeChild()),
    readStatus: vi.fn(() => null),
    clearStatus: vi.fn(),
    writeIntent: vi.fn(),
    now: vi.fn(() => NOW_MS),
    randomId: vi.fn(() => 'r0'),
    command: '/home/deck/loadkit/bench/rigbench-0.4.2',
    buildArgs: vi.fn((statusPath: string) => argv(statusPath)),
    statusDir: STATUS_DIR,
    ensureDir: vi.fn(),
    ...over,
  };
}

describe('intentFilePath', () => {
  it('builds <userData>/loadkit/bench/in-progress.json', () => {
    expect(intentFilePath('/home/deck/.config/Loadkit')).toBe('/home/deck/.config/Loadkit/loadkit/bench/in-progress.json');
  });
});

describe('uniqueStatusPath', () => {
  it('builds <statusDir>/status-<id>.json, contained under statusDir', () => {
    expect(uniqueStatusPath(STATUS_DIR, 'abc123')).toBe(`${STATUS_DIR}/status-abc123.json`);
  });
  it('sanitizes special characters in the id', () => {
    const p = uniqueStatusPath(STATUS_DIR, 'ab/cd ef');
    expect(p).toBe(`${STATUS_DIR}/status-ab_cd_ef.json`);
    expect(p.startsWith(`${STATUS_DIR}/`)).toBe(true);
  });
  it('throws on an empty id', () => {
    expect(() => uniqueStatusPath(STATUS_DIR, '')).toThrow(/invalid status file id/);
  });
  it('throws on an id that sanitizes down to a traversal-shaped string', () => {
    expect(() => uniqueStatusPath(STATUS_DIR, '../../etc/passwd')).toThrow(/invalid status file id|status path escape/);
  });
  it('FIX ROUND 2 — rejects a non-string id outright rather than coercing it via String(), which would silently make every call return the SAME path', () => {
    expect(() => uniqueStatusPath(STATUS_DIR, undefined as unknown as string)).toThrow(/invalid status file id/);
    expect(() => uniqueStatusPath(STATUS_DIR, null as unknown as string)).toThrow(/invalid status file id/);
    expect(() => uniqueStatusPath(STATUS_DIR, 42 as unknown as string)).toThrow(/invalid status file id/);
  });
});

describe('startBenchmark — sequencing', () => {
  it('destroys the window BEFORE spawning', async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      destroyWindow: () => { order.push('destroy'); },
      spawn: vi.fn((..._args) => { order.push('spawn'); return fakeChild(); }),
    });
    const spawnMock = deps.spawn as ReturnType<typeof vi.fn>;
    const promise = startBenchmark(target, deps);
    // startBenchmark runs synchronously up to its first await (waitForChild), so by now spawn has
    // already been called and we can resolve the child to let the promise finish.
    (spawnMock.mock.results[0].value as RigbenchChild & EventEmitter).emit('exit', 0, null);
    await promise;
    expect(order).toEqual(['destroy', 'spawn']);
  });

  it('clears any stale file at the fresh status path BEFORE spawning', async () => {
    const order: string[] = [];
    const clearStatus = vi.fn((p: string) => { order.push(`clear:${p}`); });
    const spawn = vi.fn(() => { order.push('spawn'); return fakeChild(); });
    const promise = startBenchmark(target, fakeDeps({ clearStatus, spawn }));
    (spawn.mock.results[0].value as RigbenchChild & EventEmitter).emit('exit', 0, null);
    await promise;
    expect(order[0]).toBe(`clear:${STATUS_PATH}`);
    expect(order[1]).toBe('spawn');
  });

  it('spawns detached with ignored stdio, using the fresh status path from buildArgs, and unrefs the child', async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    const promise = startBenchmark(target, fakeDeps({ spawn }));
    expect(spawn).toHaveBeenCalledWith('/home/deck/loadkit/bench/rigbench-0.4.2', argv(STATUS_PATH), { detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalled();
    child.emit('exit', 0, null);
    await promise;
  });

  it('never polls while the run is in flight: no setTimeout/setInterval between spawn and the child settling', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child) }));
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await promise;
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
    setIntervalSpy.mockRestore();
  });

  it('recreates the window only after the child exits, not before', async () => {
    const child = fakeChild();
    const createWindow = vi.fn();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow }));
    expect(createWindow).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await promise;
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it('deletes the status file once the outcome has been derived from it (fix round 2 — files must not leak forever)', async () => {
    const order: string[] = [];
    const clearStatus = vi.fn((p: string) => { order.push(`clear:${p}`); });
    const readStatus = vi.fn(() => { order.push('read'); return TERMINAL_SUCCESS; });
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), clearStatus, readStatus }));
    child.emit('exit', 0, null);
    await promise;
    // clear (pre-spawn) -> read (post-exit) -> clear (post-read, cleanup).
    expect(order).toEqual([`clear:${STATUS_PATH}`, 'read', `clear:${STATUS_PATH}`]);
  });
});

describe('startBenchmark — status-file semantics', () => {
  async function run(readStatus: RunDeps['readStatus']) {
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), readStatus }));
    child.emit('exit', 0, null);
    return promise;
  }

  it('treats an absent status file (readStatus -> null) as unknown, not failure and not success', async () => {
    const out = await run(() => null);
    expect(out.kind).toBe('unknown');
  });

  it('treats terminal:false as abandoned', async () => {
    const out = await run(() => ({ runId: 'alien-isolation-1000', phase: 'capture_window', terminal: false, ok: false, events: [] }));
    expect(out.kind).toBe('abandoned');
  });

  it('treats a readStatus that throws (e.g. unparseable JSON deeper in the stack) as unknown', async () => {
    const out = await run(() => { throw new Error('unparseable'); });
    expect(out.kind).toBe('unknown');
  });

  it('surfaces the bundle hash on success', async () => {
    const out = await run(() => TERMINAL_SUCCESS);
    expect(out).toEqual({
      kind: 'success',
      runId: 'alien-isolation-1000',
      bundles: [{ runId: 'bundle-1', bundleHash: 'h'.repeat(64) }],
      events: TERMINAL_SUCCESS.events,
    });
  });

  it('surfaces the error and events tail on a terminal failure', async () => {
    const out = await run(() => ({
      runId: 'alien-isolation-1000', phase: 'failed', terminal: true, ok: false, error: 'launcher never cleared',
      events: [{ at: 't', kind: 'error', detail: 'launcher never cleared' }],
    }));
    expect(out).toEqual({
      kind: 'failed',
      error: 'launcher never cleared',
      events: [{ at: 't', kind: 'error', detail: 'launcher never cleared' }],
    });
  });

  it("CRITICAL 1 — a stale/foreign snapshot (run_id from a different invocation's recipe) is never accepted, even terminal:true ok:true", async () => {
    const out = await run(() => FOREIGN_TERMINAL_SUCCESS);
    expect(out.kind).toBe('unknown');
  });

  it('FIX ROUND 2 — the third defense is independent of the first two: a snapshot for the SAME recipe but a stale run_id timestamp is rejected purely on that basis', async () => {
    // Simulates the scenario the review described: even if uniqueStatusPath/clearStatus somehow
    // both failed to prevent it, a leftover snapshot from an EARLIER run of the SAME game must
    // still be caught — by the run_id's own timestamp disagreeing with this invocation's startedAt.
    const out = await run(() => SAME_RECIPE_STALE_TIMESTAMP);
    expect(out.kind).toBe('unknown');
  });

  it('FIX ROUND 2 — accepts a run_id timestamp within a realistic few-second skew, not just an exact match (the accept side of the tolerance)', async () => {
    // Every other trust-passing fixture in this file uses an EXACT timestamp match, which would
    // stay green even if RUN_ID_TIMESTAMP_TOLERANCE_MS were accidentally set to 0 — this pins the
    // actual accept-side behavior of the tolerance window. NOW_MS is 1_000_000ms; 997s * 1000 =
    // 997_000ms, a 3s skew (rigbench's own Go-runtime startup latency), well inside the 2-minute
    // tolerance.
    const out = await run(() => ({ ...TERMINAL_SUCCESS, runId: 'alien-isolation-997' }));
    expect(out.kind).toBe('success');
  });
});

describe('startBenchmark — validating the WRITE side, not just the read side (fix round 3, Important 1)', () => {
  // Rounds 1-2 each tightened READING a persisted shape while leaving WRITING it unvalidated, which
  // reopened the same bug through a new door: round 1 added `recipeId` unguarded on read, round 2's
  // `toRunIntent` validator then rejected the very intents round 1's startBenchmark was still
  // writing without validating `target.rigbenchRecipeId` first. These tests pin the fix: validate
  // BEFORE anything else happens.

  it('refuses to start — before destroyWindow, before writing any intent, before spawning — when rigbenchRecipeId is missing', async () => {
    const badTarget = { ...target, rigbenchRecipeId: undefined } as unknown as BenchmarkTarget;
    const destroyWindow = vi.fn();
    const writeIntent = vi.fn();
    const spawn = vi.fn();
    const out = await startBenchmark(badTarget, fakeDeps({ destroyWindow, writeIntent, spawn }));
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(writeIntent).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  it('refuses to start when gameSlug is missing', async () => {
    const badTarget = { ...target, gameSlug: '' } as unknown as BenchmarkTarget;
    const destroyWindow = vi.fn();
    const writeIntent = vi.fn();
    const spawn = vi.fn();
    const out = await startBenchmark(badTarget, fakeDeps({ destroyWindow, writeIntent, spawn }));
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(writeIntent).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  it('INVARIANT: every RunIntent startBenchmark passes to writeIntent survives ACTUAL SERIALIZATION and is accepted back unchanged by toRunIntent', async () => {
    // FIX ROUND 4 — this test used to compare in-memory objects (`toRunIntent(intent)`), and that is
    // precisely why it stayed green while round 3's own `startedAt` hole shipped: NaN is `typeof
    // 'number'`, so the in-memory round trip preserved it, while JSON.stringify writes it as `null`
    // and toRunIntent then drops the field. Serializing for real is the whole point of the
    // invariant — see the NaN test below for the bug this now catches.
    const writeIntent = vi.fn();
    const child = fakeChild(4242);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent, readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    await promise;
    const written = (writeIntent.mock.calls as Array<[RunIntent | null]>).map((c) => c[0]).filter((v): v is RunIntent => v !== null);
    expect(written.length).toBeGreaterThan(0); // sanity: the run actually wrote something to check
    for (const intent of written) {
      expect(toRunIntent(JSON.parse(JSON.stringify(intent)))).toEqual(intent);
    }
  });

  it('FIX ROUND 4 — a now() returning NaN never produces an intent that serializes into an unfindable run: the live run is still reattachable', async () => {
    // The fourth instance of the class, end to end. `startedAt` was the ONE field round 3's
    // write-door validation left out. A NaN startedAt round-trips to `null`, toRunIntent drops it,
    // isRecordedProcessAlive returns false, and reattach reports a genuinely LIVE detached run as
    // abandoned — deleting the status file it was about to write its result into.
    const writeIntent = vi.fn();
    const child = fakeChild(4242);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent, now: () => NaN }));

    const pidIntent = (writeIntent.mock.calls as Array<[RunIntent | null]>).map((c) => c[0]).find((v) => v?.pid === 4242);
    expect(pidIntent).toBeDefined();
    expect(Number.isFinite(pidIntent!.startedAt)).toBe(true);

    // The real proof: take the bytes that would hit disk, hand them to reattach as a NEW Loadkit
    // process would read them, and confirm the run is still recognized as in-progress.
    const onDisk = JSON.parse(JSON.stringify(pidIntent));
    const out = await reattach(fakeReattachDeps({
      readIntent: () => onDisk as RunIntent,
      readStatus: () => null,
      getProcessStartedAt: () => pidIntent!.startedAt!,
    }));
    expect(out).toEqual({ status: 'in-progress' });

    child.emit('exit', 0, null);
    await promise;
  });

  it('FIX ROUND 4 — a child reporting a NaN pid records no pid at all rather than an unpersistable one, and the intent it does write is still valid', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(null);
    Object.defineProperty(child, 'pid', { value: NaN, configurable: true });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent }));
    child.emit('exit', 0, null);
    await promise;
    const written = (writeIntent.mock.calls as Array<[RunIntent | null]>).map((c) => c[0]).filter((v): v is RunIntent => v !== null);
    expect(written).toEqual([{ targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: STATUS_PATH }]);
    expect(toRunIntent(JSON.parse(JSON.stringify(written[0])))).toEqual(written[0]);
  });
});

describe('isPersistableIntent — the write door (fix round 4)', () => {
  const valid: RunIntent = { targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: STATUS_PATH };

  it('accepts an intent with and without the optional pid/startedAt', () => {
    expect(isPersistableIntent(valid)).toBe(true);
    expect(isPersistableIntent({ ...valid, pid: 4242, startedAt: NOW_MS })).toBe(true);
  });

  it('rejects values that are `number` in memory but `null` on disk — the exact hole round 3 left', () => {
    expect(isPersistableIntent({ ...valid, pid: 4242, startedAt: NaN })).toBe(false);
    expect(isPersistableIntent({ ...valid, pid: 4242, startedAt: Infinity })).toBe(false);
    expect(isPersistableIntent({ ...valid, pid: NaN, startedAt: NOW_MS })).toBe(false);
  });

  it('rejects an intent whose required fields the reader would drop', () => {
    expect(isPersistableIntent({ ...valid, recipeId: '' })).toBe(false);
    expect(isPersistableIntent({ ...valid, statusPath: undefined } as unknown as RunIntent)).toBe(false);
  });

  it('rejects a shape that cannot be serialized at all, rather than throwing', () => {
    const circular = { ...valid } as unknown as Record<string, unknown>;
    circular.self = circular;
    expect(isPersistableIntent(circular as unknown as RunIntent)).toBe(false);
  });

  it('CLASS CLOSURE: rejects an unknown extra field the reader would silently drop, so a future RunIntent field cannot repeat this bug unnoticed', () => {
    // The comparison is generic over both objects' keys rather than a hand-written field list —
    // add a field to RunIntent and forget to teach toRunIntent about it and this fails loudly here,
    // at the write door, instead of silently persisting something the reader throws away.
    expect(isPersistableIntent({ ...valid, someFutureField: 'x' } as unknown as RunIntent)).toBe(false);
  });
});

describe('lastResultFilePath', () => {
  it('is a sibling of the intent file, under the same bench dir', () => {
    expect(lastResultFilePath('/home/deck')).toBe('/home/deck/loadkit/bench/last-result.json');
    expect(intentFilePath('/home/deck')).toBe('/home/deck/loadkit/bench/in-progress.json');
  });
});

describe('PersistedResult — the write door a real destroy/recreate cycle depends on (fix round 1, Critical; gameSlug/order-insensitivity fix round 2)', () => {
  const success: BenchmarkOutcome = {
    kind: 'success', runId: 'alien-isolation-1000',
    bundles: [{ runId: 'alien-isolation-1000-p1', bundleHash: 'a'.repeat(64) }],
    events: [{ at: 't', kind: 'bundle_sealed', detail: 'a'.repeat(64) }],
  };

  it('round-trips every BenchmarkOutcome kind through JSON.stringify -> toPersistedResult unchanged', () => {
    const cases: PersistedResult[] = [
      { gameSlug: 'alien-isolation', outcome: { kind: 'unknown' }, unverified: false },
      { gameSlug: 'alien-isolation', outcome: { kind: 'abandoned' }, unverified: false },
      { gameSlug: 'alien-isolation', outcome: { kind: 'failed', error: 'boom', events: [{ at: 't', kind: 'error', detail: 'boom' }] }, unverified: true },
      { gameSlug: 'alien-isolation', outcome: success, unverified: true },
      // windowRestoreFailed must survive too — the whole point of Task 7's own "never swallow it" rule.
      { gameSlug: 'alien-isolation', outcome: { ...success, windowRestoreFailed: true }, unverified: false },
      // ...and whether the measured passes ran warm, which the reveal caveats the number with.
      { gameSlug: 'alien-isolation', outcome: { ...success, warmup: 'warm' }, unverified: false },
      { gameSlug: 'alien-isolation', outcome: { kind: 'failed', error: 'boom', events: [], warmup: 'cold' }, unverified: false },
    ];
    for (const c of cases) {
      const roundTripped = toPersistedResult(JSON.parse(JSON.stringify(c)));
      expect(roundTripped).toEqual(c);
    }
  });

  it('drops a warm-up value it never writes rather than guessing at it', () => {
    const r = toPersistedResult({ gameSlug: 'alien-isolation', outcome: { ...success, warmup: 'lukewarm' }, unverified: false });
    expect(r?.outcome).toEqual(success);
  });

  it('THE END-TO-END PROOF: a result survives a full destroy/recreate cycle — write via JSON.stringify, "restart" (a brand-new read with no shared state), read back exactly, including which game it belongs to', () => {
    // Simulates exactly what main/index.ts's writeLastResult/readLastResult do around a real
    // destroy() + createWindow() cycle: the ONLY channel between the process that computed the
    // outcome and the process (new renderer) that displays it is this file, written and re-parsed
    // from scratch — no in-memory reference is shared across the "restart".
    const persisted: PersistedResult = { gameSlug: 'alien-isolation', outcome: success, unverified: true };
    expect(isPersistableResult(persisted)).toBe(true);

    const diskBytes = JSON.stringify(persisted); // what a real writeFileSync would write
    const freshlyReadJson: unknown = JSON.parse(diskBytes); // a brand-new process's readFileSync + JSON.parse
    const recovered = toPersistedResult(freshlyReadJson);

    expect(recovered).toEqual(persisted);
    // The exact fields a "no number without its bundle hash" / "unverified must never be silently
    // dropped" / "never shown under the wrong game" review would check by hand:
    expect(recovered?.gameSlug).toBe('alien-isolation');
    expect(recovered?.outcome.kind).toBe('success');
    expect(recovered?.unverified).toBe(true);
    expect((recovered?.outcome as { bundles: { bundleHash: string }[] }).bundles[0].bundleHash).toBe('a'.repeat(64));
  });

  it('rejects a persisted result with no game identity — a result with nowhere to be delivered is not a legitimate result (fix round 2, Critical)', () => {
    expect(toPersistedResult({ outcome: success, unverified: false })).toBeNull(); // missing gameSlug
    expect(toPersistedResult({ gameSlug: '', outcome: success, unverified: false })).toBeNull(); // empty
    expect(toPersistedResult({ gameSlug: 123, outcome: success, unverified: false })).toBeNull(); // non-string
    expect(isPersistableResult({ gameSlug: '', outcome: success, unverified: false })).toBe(false);
  });

  it('rejects a shape the reader would not accept back unchanged', () => {
    expect(isPersistableResult({ gameSlug: 'x', outcome: { kind: 'success' } as unknown as BenchmarkOutcome, unverified: false })).toBe(false);
    expect(isPersistableResult({ gameSlug: 'x', outcome: success, unverified: 'yes' as unknown as boolean })).toBe(false);
  });

  it('rejects a shape that cannot be serialized at all, rather than throwing', () => {
    const circular = { gameSlug: 'x', outcome: success } as unknown as Record<string, unknown>;
    circular.self = circular;
    expect(isPersistableResult(circular as unknown as PersistedResult)).toBe(false);
  });

  it('toPersistedResult fails closed to null on garbage, never throws', () => {
    expect(toPersistedResult(null)).toBeNull();
    expect(toPersistedResult('a string')).toBeNull();
    expect(toPersistedResult({})).toBeNull();
    expect(toPersistedResult({ gameSlug: 'x', outcome: { kind: 'unknown' } })).toBeNull(); // missing `unverified`
    expect(toPersistedResult({ gameSlug: 'x', outcome: { kind: 'made-up-fifth-kind' }, unverified: false })).toBeNull();
    expect(toPersistedResult({ gameSlug: 'x', outcome: { kind: 'success' }, unverified: false })).toBeNull(); // missing runId
  });

  it('drops a single garbled bundle/event rather than failing the whole outcome, mirroring toValidatedSnapshot', () => {
    const recovered = toPersistedResult({
      gameSlug: 'x',
      outcome: {
        kind: 'success', runId: 'x-1',
        bundles: [{ runId: 'x-1-p1', bundleHash: 'ok' }, { runId: 'not-a-bundle' }],
        events: [{ at: 't', kind: 'k' }, { at: 't' }],
      },
      unverified: false,
    });
    expect(recovered?.outcome).toMatchObject({
      kind: 'success',
      bundles: [{ runId: 'x-1-p1', bundleHash: 'ok' }],
      events: [{ at: 't', kind: 'k', detail: undefined }],
    });
  });

  it('a windowRestoreFailed that is not actually a boolean is dropped, never coerced to a confident false', () => {
    const recovered = toPersistedResult({ gameSlug: 'x', outcome: { kind: 'unknown', windowRestoreFailed: 'yes' }, unverified: false });
    expect(recovered?.outcome).toEqual({ kind: 'unknown' });
    expect(recovered?.outcome).not.toHaveProperty('windowRestoreFailed');
  });

  describe('isPersistableResult is order-insensitive (fix round 2, Important 3)', () => {
    // THE PRODUCTION WRITE DOOR, exercised directly — the reviewer's note that service.test.ts's
    // fake store bypassed this entirely. This IS the gate main/index.ts's writeLastResultFile
    // calls before ever touching disk.
    it('accepts a value whose object keys were written in a DIFFERENT order than toPersistedResult would construct, at every nesting level', () => {
      // gameSlug/outcome/unverified reordered; kind/windowRestoreFailed reordered inside outcome;
      // bundleHash/runId reordered inside a bundle element. None of this changes the VALUE, only
      // the literal's key order — a purely cosmetic difference from how bench/service.ts happens
      // to construct it today.
      const reordered = {
        unverified: true,
        outcome: {
          windowRestoreFailed: true,
          bundles: [{ bundleHash: 'a'.repeat(64), runId: 'alien-isolation-1000-p1' }],
          events: [{ detail: 'a'.repeat(64), kind: 'bundle_sealed', at: 't' }],
          runId: 'alien-isolation-1000',
          kind: 'success',
        },
        gameSlug: 'alien-isolation',
      } as unknown as PersistedResult;
      expect(isPersistableResult(reordered)).toBe(true);
    });

    it('THE BUG THIS CLOSES: the OLD implementation (JSON.stringify(validated) === JSON.stringify(result)) would have refused this exact reordered-but-equivalent value', () => {
      const canonical: PersistedResult = { gameSlug: 'x', outcome: { kind: 'unknown' }, unverified: false };
      const reordered = { outcome: { kind: 'unknown' }, unverified: false, gameSlug: 'x' } as unknown as PersistedResult;
      // Both are accepted by the CURRENT (order-insensitive) implementation...
      expect(isPersistableResult(canonical)).toBe(true);
      expect(isPersistableResult(reordered)).toBe(true);
      // ...proving the fix: a naive string-equality check on the two serializations would
      // disagree here even though the values are identical, which is exactly what made the old
      // implementation a latent total-loss switch on nothing more than literal formatting.
      expect(JSON.stringify(canonical)).not.toBe(JSON.stringify(reordered));
    });

    it('still rejects a GENUINE mismatch, not just an order difference (deep-equal is not a no-op)', () => {
      const result: PersistedResult = { gameSlug: 'x', outcome: { kind: 'unknown' }, unverified: false };
      // toPersistedResult would silently drop an unknown extra field on `outcome`'s sibling
      // object — but a field present in `result` and absent from what the reader reconstructs
      // must still fail, mirroring isPersistableIntent's CLASS CLOSURE test.
      const withExtraField = { ...result, someFutureField: 'x' } as unknown as PersistedResult;
      expect(isPersistableResult(withExtraField)).toBe(false);
    });
  });
});

describe('startBenchmark — buildArgs validation (fix round 2, Important)', () => {
  it('refuses to spawn when the argv from buildArgs does not reference the fresh status path', async () => {
    const spawn = vi.fn();
    const createWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: () => argv('/some/other/path.json'),
      spawn,
      createWindow,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(out.kind).toBe('failed');
  });

  it('refuses to spawn when buildArgs does not return an array at all', async () => {
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: () => 'not an array' as unknown as string[],
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  it("FIX ROUND 3 — the guard is positional, not `includes`: statusPath appearing as some OTHER flag's value (with --status-file pointing elsewhere) must still be refused", async () => {
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      // Would have passed a naive `args.includes(statusPath)` check — statusPath IS in the array,
      // just not as --status-file's value.
      buildArgs: (statusPath) => [...argv('/elsewhere/status.json'), '--recipe-dir', statusPath],
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  // This test reaches argvTargetsStatusPath's OWN try/catch, and must keep doing so — that is why
  // the status-path check is FIRST in guardArgv (fix round 2, Minor 1: after round 1 added the
  // required-flags guard ahead of it, this started passing because safeMissingRequiredFlags
  // short-circuited, and round 4's actual guard could have been deleted with the suite still green).
  // If the ordering in guardArgv ever changes, this test stops testing what it says it tests.
  it('FIX ROUND 4 — an argv whose own indexOf throws is refused, not propagated: the inspection sat OUTSIDE buildArgs\'s try, with the window already destroyed', async () => {
    const spawn = vi.fn();
    const createWindow = vi.fn();
    const hostileArgs = ['gamerun'] as string[];
    Object.defineProperty(hostileArgs, 'indexOf', { value: () => { throw new Error('exotic array-like'); } });
    const out = await startBenchmark(target, fakeDeps({ buildArgs: () => hostileArgs, spawn, createWindow }));
    expect(spawn).not.toHaveBeenCalled();
    expect(createWindow).toHaveBeenCalledTimes(1); // the window is given back, not stranded
    expect(out.kind).toBe('failed');
    // Names the STATUS-PATH problem and NOTHING ELSE. The `not.toContain('--ladder')` is the
    // discriminating half: `--status-file` is itself one of the required flags, so a
    // fail-closed-to-"everything is missing" verdict from safeMissingRequiredFlags would also
    // mention it — and this test would pass while testing its neighbour. The flag-inventory message
    // lists every required flag; the status-path message lists none of the others.
    if (out.kind === 'failed') {
      expect(out.error).toMatch(/--status-file/);
      expect(out.error).not.toContain('--ladder');
    }
  });
});

describe('startBenchmark — a snapshot shape deriveOutcome cannot survive (fix round 4, Critical)', () => {
  // `readStatus` is DECLARED to return StatusSnapshot | null, but that is an aspiration about the
  // wiring, not a runtime guarantee — the same aspiration readIntent makes, which round 2 proved is
  // worth nothing across an injection boundary. A trusted-LOOKING snapshot with no `events` array
  // reached deriveOutcome -> extractBundles -> `events.length` and threw a TypeError out of both
  // entry points. Two layers now stop it: toValidatedSnapshot at the read door, safeDeriveOutcome
  // behind it. These tests pin the PROPERTY (resolves, never fabricates), which either layer alone
  // would satisfy — so neither can be removed without the other still holding the line.
  async function run(readStatus: RunDeps['readStatus']) {
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), readStatus }));
    child.emit('exit', 0, null);
    return promise;
  }

  it('resolves instead of rejecting when the snapshot has no events array at all', async () => {
    const out = await run(() => ({ runId: 'alien-isolation-1000', phase: 'done', terminal: true, ok: true } as unknown as StatusSnapshot));
    expect(out).toEqual({ kind: 'success', runId: 'alien-isolation-1000', bundles: [], events: [] });
  });

  it('resolves unknown when reading a field of the snapshot itself throws', async () => {
    const hostile = { runId: 'alien-isolation-1000', phase: 'done', terminal: true, ok: true };
    Object.defineProperty(hostile, 'events', { get() { throw new Error('hostile getter'); }, enumerable: true });
    const out = await run(() => hostile as unknown as StatusSnapshot);
    expect(out.kind).toBe('unknown');
  });

  it('never treats a snapshot with a non-boolean terminal/ok as a result', async () => {
    const out = await run(() => ({ runId: 'alien-isolation-1000', phase: 'done', terminal: 'true', ok: 1, events: [] } as unknown as StatusSnapshot));
    expect(out.kind).toBe('unknown');
  });
});

describe('startBenchmark — degenerate randomId (fix round 2, Important)', () => {
  it('a randomId returning undefined fails closed instead of silently producing a constant status path', async () => {
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({ randomId: () => undefined as unknown as string, spawn }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });
});

describe('startBenchmark — run intent', () => {
  it('persists intent (target slug + recipe id + fresh status path) before destroying the window, then updates it with pid+startedAt, then clears it after reading the status file', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(4242);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent, readStatus: () => TERMINAL_SUCCESS }));
    // First call: written before spawn, pid not yet known.
    expect(writeIntent).toHaveBeenNthCalledWith(1, { targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: STATUS_PATH });
    // Second call: updated with the child's pid + a start-time stamp once spawn returns.
    expect(writeIntent).toHaveBeenNthCalledWith(2, {
      targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: STATUS_PATH, pid: 4242, startedAt: NOW_MS,
    });
    child.emit('exit', 0, null);
    await promise;
    // Final call: cleared once the run is resolved.
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });

  it('does not write a pid/startedAt update when the spawned child reports no pid', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(null);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent }));
    expect(writeIntent).toHaveBeenCalledTimes(1);
    child.emit('exit', 0, null);
    await promise;
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });

  it('does not write a pid update when child.pid is a throwing getter (guarded, never crashes)', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(null);
    Object.defineProperty(child, 'pid', { get() { throw new Error('pid getter blew up'); } });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent }));
    expect(writeIntent).toHaveBeenCalledTimes(1);
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'unknown' }));
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });
});

describe('startBenchmark — window restoration (Important 3)', () => {
  it('retries createWindow and succeeds without flagging windowRestoreFailed', async () => {
    const child = fakeChild();
    let attempts = 0;
    const createWindow = vi.fn(() => {
      attempts += 1;
      if (attempts < 2) throw new Error('transient Electron hiccup');
    });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow, readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    const out = await promise;
    expect(createWindow).toHaveBeenCalledTimes(2);
    expect(out.windowRestoreFailed).toBeUndefined();
    expect(out.kind).toBe('success');
  });

  it('surfaces windowRestoreFailed when every retry still throws, and still resolves (never rejects)', async () => {
    const child = fakeChild();
    const createWindow = vi.fn(() => { throw new Error('display gone'); });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow, readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    const out = await promise;
    expect(createWindow.mock.calls.length).toBeGreaterThan(1);
    expect(out).toEqual(expect.objectContaining({ kind: 'success', windowRestoreFailed: true }));
  });
});

describe('startBenchmark — never deleting an untrusted status file (fix round 3, Important 2)', () => {
  it('does NOT delete the status file when the trust check rejects the snapshot — only intent is cleared', async () => {
    const clearStatus = vi.fn();
    const writeIntent = vi.fn();
    const child = fakeChild();
    // FOREIGN_TERMINAL_SUCCESS fails the recipe-id prefix check entirely — the file at statusPath
    // is left in place for diagnosis rather than erased.
    const promise = startBenchmark(target, fakeDeps({
      spawn: vi.fn(() => child), clearStatus, writeIntent, readStatus: () => FOREIGN_TERMINAL_SUCCESS,
    }));
    child.emit('exit', 0, null);
    const out = await promise;
    expect(out.kind).toBe('unknown');
    // clearStatus was called once, pre-spawn, on the (then-empty) fresh path — NOT a second time
    // after reading back an untrusted snapshot.
    expect(clearStatus).toHaveBeenCalledTimes(1);
    expect(clearStatus).toHaveBeenCalledWith(STATUS_PATH);
    // The intent is still cleared regardless — reattach must not think this run is still pending.
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });

  it('DOES delete the status file when the trust check passes', async () => {
    const clearStatus = vi.fn();
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), clearStatus, readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    await promise;
    // Pre-spawn clear, then the post-read cleanup clear — both on the same trusted path.
    expect(clearStatus).toHaveBeenCalledTimes(2);
  });
});

describe('startBenchmark — async spawn failure (Critical 2)', () => {
  it('an asynchronous "error" event (EACCES/EAGAIN/ENOMEM-style) settles the wait, recreates the window, clears intent, and resolves failed — never hangs', async () => {
    const child = fakeChild();
    const createWindow = vi.fn();
    const writeIntent = vi.fn();
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow, writeIntent }));
    child.emit('error', new Error('EACCES'));
    const out = await promise;
    expect(out.kind).toBe('failed');
    expect(out.kind === 'failed' && out.error).toMatch(/EACCES/);
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });

  it('does not read the status file when the child reports "error" instead of "exit"', async () => {
    const child = fakeChild();
    const readStatus = vi.fn(() => TERMINAL_SUCCESS);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), readStatus }));
    child.emit('error', new Error('EACCES'));
    await promise;
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('MINOR — double-settle: when both "exit" and "error" fire, only the FIRST one determines the outcome (the latch), and window restoration happens exactly once', async () => {
    const child = fakeChild();
    const createWindow = vi.fn();
    const readStatus = vi.fn(() => TERMINAL_SUCCESS);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow, readStatus }));
    child.emit('exit', 0, null); // fires first -> should win
    child.emit('error', new Error('should be ignored, already settled'));
    const out = await promise;
    expect(out.kind).toBe('success');
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it('MINOR — double-settle the other way: "error" firing first wins even if "exit" fires afterward', async () => {
    const child = fakeChild();
    const createWindow = vi.fn();
    const readStatus = vi.fn(() => TERMINAL_SUCCESS);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), createWindow, readStatus }));
    child.emit('error', new Error('EACCES')); // fires first -> should win
    child.emit('exit', 0, null);
    const out = await promise;
    expect(out.kind).toBe('failed');
    expect(readStatus).not.toHaveBeenCalled();
    expect(createWindow).toHaveBeenCalledTimes(1);
  });
});

describe('startBenchmark — never rejects, even when injected deps throw', () => {
  it('aborts BEFORE spawning when destroyWindow throws, and clears intent — never measures beside a possibly-live renderer', async () => {
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      destroyWindow: () => { throw new Error('window already destroyed'); },
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  it('recreates the window and returns failed when buildArgs throws, without ever spawning', async () => {
    const createWindow = vi.fn();
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: () => { throw new Error('could not resolve recipe dir'); },
      createWindow,
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(out.kind).toBe('failed');
  });

  it('recreates the window and returns failed when spawn throws synchronously', async () => {
    const createWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      spawn: () => { throw new Error('ENOENT: rigbench binary missing'); },
      createWindow,
    }));
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(out.kind).toBe('failed');
  });

  it('never rejects when writeIntent throws at every call site', async () => {
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({
      spawn: vi.fn(() => child),
      writeIntent: () => { throw new Error('disk full'); },
      readStatus: () => TERMINAL_SUCCESS,
    }));
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'success' }));
  });

  it('never hangs when the spawned child.on throws instead of registering a listener — resolves failed, window restored', async () => {
    const createWindow = vi.fn();
    const badChild = { pid: 1, unref: vi.fn(), on: () => { throw new Error('not an emitter'); } } as unknown as RigbenchChild;
    const out = await startBenchmark(target, fakeDeps({ spawn: vi.fn(() => badChild), createWindow }));
    expect(out.kind).toBe('failed');
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it('never rejects when child.unref throws', async () => {
    const child = fakeChild();
    (child.unref as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('EPERM'); });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'success' }));
  });

  it('never rejects when clearStatus throws (either the pre-spawn or the post-read call)', async () => {
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({
      spawn: vi.fn(() => child),
      clearStatus: () => { throw new Error('EACCES'); },
      readStatus: () => TERMINAL_SUCCESS,
    }));
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'success' }));
  });

  it('never rejects when deps.now() throws — falls back to Date.now() so startedAt is still recorded', async () => {
    const child = fakeChild(4242);
    const writeIntent = vi.fn();
    const promise = startBenchmark(target, fakeDeps({
      spawn: vi.fn(() => child),
      now: () => { throw new Error('clock unavailable'); },
      writeIntent,
      readStatus: () => TERMINAL_SUCCESS,
    }));
    child.emit('exit', 0, null);
    await promise;
    const pidWrite = (writeIntent.mock.calls as Array<[RunIntent | null]>).find((c) => c[0]?.pid === 4242);
    expect(pidWrite?.[0]?.startedAt).toEqual(expect.any(Number));
  });
});

function fakeReattachDeps(over: Partial<ReattachDeps> = {}): ReattachDeps {
  return {
    readIntent: vi.fn(() => null),
    writeIntent: vi.fn(),
    readStatus: vi.fn(() => null),
    clearStatus: vi.fn(),
    getProcessStartedAt: vi.fn(() => null),
    ...over,
  };
}

// A non-terminal snapshot that DOES pass the trust check for STALE_INTENT (same recipe, run_id
// timestamp agreeing with its startedAt) — i.e. this run's own, still-unfinished status file.
// Fix round 4 made the abandoned branch judge before deleting, so "is this snapshot ours" is now
// load-bearing on that path too, and these fixtures have to say which case they mean.
const NON_TERMINAL_THIS_RUN: StatusSnapshot = {
  runId: 'alien-isolation-1000', phase: 'capture_window', terminal: false, ok: false, events: [],
};
// ...and the same thing from a DIFFERENT run, which must never be deleted out from under it.
const NON_TERMINAL_FOREIGN: StatusSnapshot = { ...NON_TERMINAL_THIS_RUN, runId: 'some-other-game-1699999999' };

const STALE_INTENT: RunIntent = {
  targetSlug: 'alien-isolation',
  recipeId: 'alien-isolation',
  statusPath: STATUS_PATH,
  pid: 4242,
  startedAt: NOW_MS,
};

// The launch-time limiter restore needs to know whether a detached rigbench is still alive WITHOUT
// consuming anything: reattach() clears the intent on 'resolved', which at launch would lose a
// crash-recovered result before the renderer could take it.
describe('isRunInProgress', () => {
  it('is true for a live recorded process with a non-terminal status, and writes nothing', () => {
    const writeIntent = vi.fn();
    const clearStatus = vi.fn();
    const d = fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => NON_TERMINAL_THIS_RUN, getProcessStartedAt: () => NOW_MS, writeIntent, clearStatus });
    expect(isRunInProgress(d)).toBe(true);
    expect(writeIntent).not.toHaveBeenCalled();
    expect(clearStatus).not.toHaveBeenCalled();
  });
  it('is false with no intent', () => {
    expect(isRunInProgress(fakeReattachDeps())).toBe(false);
  });
  it('is false once the run wrote a terminal status, and leaves the intent for reattach to resolve', () => {
    const writeIntent = vi.fn();
    const d = fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => TERMINAL_SUCCESS, getProcessStartedAt: () => NOW_MS, writeIntent });
    expect(isRunInProgress(d)).toBe(false);
    expect(writeIntent).not.toHaveBeenCalled();
  });
  it('is false when the recorded process is gone, and leaves the intent for reattach to resolve', () => {
    const writeIntent = vi.fn();
    const d = fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => NON_TERMINAL_THIS_RUN, getProcessStartedAt: () => null, writeIntent });
    expect(isRunInProgress(d)).toBe(false);
    expect(writeIntent).not.toHaveBeenCalled();
  });
});

describe('reattach', () => {
  it('returns {status: "none"} when there is no in-progress run', async () => {
    const out = await reattach(fakeReattachDeps());
    expect(out).toEqual({ status: 'none' });
  });

  it('finds an in-progress run after a restart: a terminal status resolves, clears the intent, and deletes the status file', async () => {
    const writeIntent = vi.fn();
    const clearStatus = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => TERMINAL_SUCCESS,
      writeIntent,
      clearStatus,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: expect.objectContaining({ kind: 'success' }), gameSlug: 'alien-isolation' });
    expect(writeIntent).toHaveBeenCalledWith(null);
    expect(clearStatus).toHaveBeenCalledWith(STATUS_PATH);
  });

  it('rejects a stale/foreign terminal snapshot the same way startBenchmark does — resolved but unknown, never a fabricated result', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => FOREIGN_TERMINAL_SUCCESS,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'unknown' }, gameSlug: 'alien-isolation' });
  });

  it('FIX ROUND 3 — does NOT delete the status file when the trust check rejects it, but still clears the intent', async () => {
    const clearStatus = vi.fn();
    const writeIntent = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => FOREIGN_TERMINAL_SUCCESS,
      clearStatus,
      writeIntent,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'unknown' }, gameSlug: 'alien-isolation' });
    expect(clearStatus).not.toHaveBeenCalled();
    expect(writeIntent).toHaveBeenCalledWith(null);
  });

  it('FIX ROUND 2 — CRITICAL: a legacy intent file with no recipeId never throws (reattach must resolve before any window exists) and is treated as no intent', async () => {
    const legacyIntent = { targetSlug: 'alien-isolation', statusPath: STATUS_PATH, pid: 4242 }; // no recipeId at all
    await expect(reattach(fakeReattachDeps({ readIntent: () => legacyIntent as unknown as RunIntent }))).resolves.toEqual({ status: 'none' });
  });

  it('FIX ROUND 2 — a malformed intent (not an object) is treated as no intent, never thrown on', async () => {
    await expect(reattach(fakeReattachDeps({ readIntent: () => 'garbage' as unknown as RunIntent }))).resolves.toEqual({ status: 'none' });
  });

  it('reports {status:"in-progress"} (never null/nothing-to-do) when the recorded process is genuinely still alive, and leaves the intent in place', async () => {
    const writeIntent = vi.fn();
    const getProcessStartedAt = vi.fn(() => NOW_MS); // matches STALE_INTENT.startedAt exactly
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => NON_TERMINAL_THIS_RUN,
      getProcessStartedAt,
      writeIntent,
    }));
    expect(out).toEqual({ status: 'in-progress' });
    expect(writeIntent).not.toHaveBeenCalled();
  });

  it('IMPORTANT 5 — a pid whose current start time does NOT match the recorded one (recycled pid) is treated as gone, resolving abandoned', async () => {
    const writeIntent = vi.fn();
    // Some unrelated process now happens to hold pid 4242, started long after the benchmark's own
    // process did.
    const getProcessStartedAt = vi.fn(() => 9_999_999);
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => NON_TERMINAL_THIS_RUN,
      getProcessStartedAt,
      writeIntent,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
    expect(writeIntent).toHaveBeenCalledWith(null);
  });

  it('reports abandoned when the pid is gone (getProcessStartedAt -> null) and the status is non-terminal, clears the intent, and deletes the status file', async () => {
    const writeIntent = vi.fn();
    const clearStatus = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => NON_TERMINAL_THIS_RUN,
      getProcessStartedAt: () => null,
      writeIntent,
      clearStatus,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
    expect(writeIntent).toHaveBeenCalledWith(null);
    expect(clearStatus).toHaveBeenCalledWith(STATUS_PATH);
  });

  it('FIX ROUND 4 — the abandoned branch judges before deleting too: a non-terminal snapshot that is NOT ours is left in place, not erased', async () => {
    // The last "delete without judging" site. A non-terminal status file that fails the trust check
    // is plausibly a DIFFERENT, still-running benchmark's only channel for reporting its result —
    // a second Loadkit instance, or our own detached child after the intent was rewritten. Deleting
    // it destroys a live run's result, which is the one thing this module exists to prevent.
    const clearStatus = vi.fn();
    const writeIntent = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => NON_TERMINAL_FOREIGN,
      getProcessStartedAt: () => null,
      clearStatus,
      writeIntent,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
    expect(clearStatus).not.toHaveBeenCalled();
    expect(writeIntent).toHaveBeenCalledWith(null); // the intent is still cleared either way
  });

  it('FIX ROUND 4 — CRITICAL: a snapshot missing its events array never rejects out of reattach (there is no window to fall back to at app start)', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => ({ runId: 'alien-isolation-1000', phase: 'done', terminal: true, ok: true } as unknown as StatusSnapshot),
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'success', runId: 'alien-isolation-1000', bundles: [], events: [] }, gameSlug: 'alien-isolation' });
  });

  it('FIX ROUND 4 — a snapshot whose `terminal` is a throwing getter never rejects: that property access sat outside the try', async () => {
    const hostile = { runId: 'alien-isolation-1000', phase: 'done', ok: true, events: [] };
    Object.defineProperty(hostile, 'terminal', { get() { throw new Error('hostile getter'); }, enumerable: true });
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => hostile as unknown as StatusSnapshot,
      getProcessStartedAt: () => null,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
  });

  it('reports abandoned when the pid is gone and no status file was ever written', async () => {
    const out = await reattach(fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => null, getProcessStartedAt: () => null }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
  });

  it('treats an intent with no recorded pid/startedAt (crash before spawn ever returned) as gone, never calling getProcessStartedAt', async () => {
    const getProcessStartedAt = vi.fn(() => { throw new Error('should not be called with no pid'); });
    const out = await reattach(fakeReattachDeps({
      readIntent: () => ({ targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: '/x/status.json' }),
      readStatus: () => null,
      getProcessStartedAt,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
    expect(getProcessStartedAt).not.toHaveBeenCalled();
  });

  it('never rejects when readIntent throws', async () => {
    const out = await reattach(fakeReattachDeps({ readIntent: () => { throw new Error('corrupt intent file'); } }));
    expect(out).toEqual({ status: 'none' });
  });

  it('never rejects when getProcessStartedAt throws — fails toward abandoned, not toward a stuck phantom run', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => null,
      getProcessStartedAt: () => { throw new Error('/proc read failed'); },
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: 'alien-isolation' });
  });
});

describe('CLASS CLOSURE (fix round 4) — the invariant over EVERY persisted field, not the four bugs that were found', () => {
  // Four rounds have each closed one INSTANCE of "one side of a persistence boundary is validated
  // and the other drifts", and each fix reopened the class through a new door — most recently
  // `startedAt`, the single field round 3's field-by-field write-door validation left out. Auditing
  // today's five fields by hand is what round 3 did, and it is what failed. So this block asserts
  // the PROPERTY over the whole cross product of adversarial values for every injected input that
  // feeds a persisted field, and it asserts it after ACTUAL SERIALIZATION:
  //
  //     whatever startBenchmark hands to writeIntent, toRunIntent(JSON.parse(JSON.stringify(it)))
  //     equals it — and if a pid was recorded, the serialized bytes still identify the live run.
  //
  // A future field added to RunIntent is covered by construction: it will be written by this same
  // path and checked by this same assertion, with no one having to remember to extend a list.

  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { warn.mockRestore(); error.mockRestore(); });

  // Everything an injected dependency could hand back where a number is expected, including the
  // three shapes that are `typeof 'number'` but do NOT survive JSON: NaN and ±Infinity.
  const NOW_VALUES: Array<[string, () => number]> = [
    ['NaN', () => NaN],
    ['Infinity', () => Infinity],
    ['-Infinity', () => -Infinity],
    ['zero', () => 0],
    ['negative', () => -1],
    ['fractional', () => 1.5],
    ['MAX_SAFE_INTEGER', () => Number.MAX_SAFE_INTEGER],
    ['a numeric string', () => '1000' as unknown as number],
    ['null', () => null as unknown as number],
    ['undefined', () => undefined as unknown as number],
    ['an object', () => ({}) as unknown as number],
    ['a throw', () => { throw new Error('clock gone'); }],
  ];
  const PID_VALUES: Array<[string, unknown]> = [
    ['NaN', NaN], ['Infinity', Infinity], ['zero', 0], ['negative', -1], ['fractional', 1.5],
    ['a real pid', 4242], ['MAX_SAFE_INTEGER', Number.MAX_SAFE_INTEGER],
    ['undefined', undefined], ['null', null], ['a numeric string', '4242'], ['an object', {}],
  ];
  const ID_VALUES = ['r0', 'a.b-c_d', 'weird/id with spaces', 'x'.repeat(200), '..hidden'];

  function childWithPid(pid: unknown): RigbenchChild & { emit: EventEmitter['emit'] } {
    const ee = new EventEmitter() as unknown as RigbenchChild & EventEmitter & { emit: EventEmitter['emit'] };
    Object.defineProperty(ee, 'pid', { value: pid, configurable: true, enumerable: true });
    ee.unref = vi.fn();
    return ee;
  }

  /** Did safeWriteIntent's last-resort refusal fire? It exists to catch a FUTURE RunIntent field
   *  whose write-door guard someone forgot — so in the present it must stay dormant. If it starts
   *  firing for values the per-field guards are supposed to handle (a NaN pid, a NaN clock), the
   *  field guard has silently regressed and the backstop is quietly papering over it, which is the
   *  exact "two layers, one rotted, nobody notices" shape this whole file keeps getting bitten by. */
  function refusalFired(): boolean {
    return error.mock.calls.some((c: unknown[]) => typeof c[0] === 'string' && c[0].includes('refusing to persist a run intent'));
  }

  async function intentsWrittenBy(over: Partial<RunDeps>, pid: unknown): Promise<RunIntent[]> {
    error.mockClear();
    const writeIntent = vi.fn();
    const child = childWithPid(pid);
    const promise = startBenchmark(target, fakeDeps({ ...over, spawn: vi.fn(() => child), writeIntent }));
    child.emit('exit', 0, null);
    await promise;
    return (writeIntent.mock.calls as Array<[RunIntent | null]>).map((c) => c[0]).filter((v): v is RunIntent => v !== null);
  }

  it('every intent written under any combination of a hostile clock and a hostile pid survives serialization unchanged', async () => {
    for (const [nowLabel, now] of NOW_VALUES) {
      for (const [pidLabel, pid] of PID_VALUES) {
        const written = await intentsWrittenBy({ now }, pid);
        expect(written.length, `${nowLabel} / ${pidLabel}: nothing was persisted at all`).toBeGreaterThan(0);
        // Each field is made persistable AT ITS OWN DOOR (safeNow's clock fallback, safeChildPid's
        // integer check) — the write-door backstop must not be the thing rescuing us here, or the
        // per-field guard has regressed behind it unnoticed.
        expect(refusalFired(), `now=${nowLabel} pid=${pidLabel}: the write-door backstop fired, meaning a per-field guard did not do its job`).toBe(false);
        for (const intent of written) {
          expect(
            toRunIntent(JSON.parse(JSON.stringify(intent))),
            `now=${nowLabel} pid=${pidLabel} did not survive serialization`,
          ).toEqual(intent);
        }
      }
    }
  });

  it('whenever a pid IS recorded, the serialized bytes still identify the run as live — a live run is never reported abandoned', async () => {
    // This is the consequence the class actually produces, and the one that costs a result: an
    // intent that fails to round-trip makes isRecordedProcessAlive say "gone", which reports a
    // running detached benchmark as abandoned AND deletes the status file it is writing into.
    for (const [nowLabel, now] of NOW_VALUES) {
      for (const [pidLabel, pid] of PID_VALUES) {
        const recorded = (await intentsWrittenBy({ now }, pid)).find((i) => i.pid !== undefined);
        if (!recorded) continue; // an unusable pid is legitimately not recorded at all
        const onDisk = JSON.parse(JSON.stringify(recorded));
        const out = await reattach(fakeReattachDeps({
          readIntent: () => onDisk as RunIntent,
          readStatus: () => null,
          getProcessStartedAt: () => recorded.startedAt!,
        }));
        expect(out, `now=${nowLabel} pid=${pidLabel}: a live run was not findable after serialization`).toEqual({ status: 'in-progress' });
      }
    }
  });

  it('the status path is the other persisted field: every id that yields a path yields one that round-trips', async () => {
    for (const id of ID_VALUES) {
      const written = await intentsWrittenBy({ randomId: () => id }, 4242);
      for (const intent of written) {
        expect(typeof intent.statusPath, `id=${id}`).toBe('string');
        expect(toRunIntent(JSON.parse(JSON.stringify(intent))), `id=${id}`).toEqual(intent);
      }
    }
  });

  it('an invalid target persists NOTHING — the only other way a bad field could reach the intent file', async () => {
    for (const bad of [{ rigbenchRecipeId: undefined }, { rigbenchRecipeId: '' }, { gameSlug: undefined }, { gameSlug: '' }, { rigbenchRecipeId: 42 }, { gameSlug: {} }]) {
      const writeIntent = vi.fn();
      const spawn = vi.fn();
      const out = await startBenchmark({ ...target, ...bad } as unknown as BenchmarkTarget, fakeDeps({ writeIntent, spawn }));
      expect(out.kind, JSON.stringify(bad)).toBe('failed');
      expect(writeIntent, JSON.stringify(bad)).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    }
  });
});

// FIX ROUND 4: the `sweepOrphanedStatusFiles` describe block that lived here is removed along with
// the function. Its 5 tests only pinned the `status-*.json` name filter and never-throws — they
// blessed the dangerous behavior (deleting a LIVE detached run's status file, and the untrusted
// files round 3 deliberately preserved) rather than constraining it. See the note at the end of
// run.ts for the full reasoning and for what a safe implementation would have to do.

// ---------------------------------------------------------------------------------------------
// THE DISCARDED WARM-UP PASS (2026-08-09, the rigbench-invocation fix).
//
// A first pass on a cold shader cache under-reports, worst exactly where the product is (the
// lows). rigbench models that honestly: `--cache-warmed` defaults false and a false aggregate is
// marked INVALID — and on real data `cache_warmed` had to enter the comparability key, so a cold
// run is a DIFFERENT SERIES, not a warm one with a caveat.
//
// So the single rule these tests exist to pin, from both sides:
//     --cache-warmed is passed if and only if a warm-up pass actually completed.
// Every degradation — a throw, a bad argv, a non-zero exit, a missing/non-terminal/not-ok/
// untrusted status file — must answer "no", and the measured run must still happen without the
// flag. Asserting a warm-up that did not happen is the one thing the flag exists to prevent.
// ---------------------------------------------------------------------------------------------

const WARMUP_STATUS_PATH = uniqueStatusPath(STATUS_DIR, 'r1');

/** randomId that yields r0 (the MEASURED status path) then r1 (the WARM-UP's) — the real
 *  contract, which is that consecutive calls differ. */
function sequentialIds() {
  let n = 0;
  return vi.fn(() => `r${n++}`);
}

/** A spawn that settles each child on its own, so a test does not have to reach into
 *  `spawn.mock.results` between two awaits. `codes[i]` is the i-th child's exit code; the last
 *  entry repeats. `null` means the child emits 'error' instead of 'exit'. */
function autoSpawn(codes: (number | null)[] = [0]) {
  let i = 0;
  // Params are declared explicitly (rather than `vi.fn(() => ...)`) purely so `mock.calls[n][1]` is
  // typed as the argv these tests read it as.
  return vi.fn((_command: string, _args: string[], _options: { detached: true; stdio: 'ignore' }) => {
    const code = codes[Math.min(i, codes.length - 1)];
    i += 1;
    const child = fakeChild();
    queueMicrotask(() => {
      if (code === null) child.emit('error', new Error('spawn failed'));
      else child.emit('exit', code, null);
    });
    return child;
  });
}

const WARMUP_OK: StatusSnapshot = { ...TERMINAL_SUCCESS, runId: 'alien-isolation-1000' };

/** deps with a warm-up wired up the way main/index.ts wires it: a separate argv builder pointed at
 *  a throwaway bundles dir/store, which this module never sees or cares about. */
function warmupDeps(over: Partial<RunDeps> = {}, warmupStatus: StatusSnapshot | null = WARMUP_OK): RunDeps {
  return fakeDeps({
    randomId: sequentialIds(),
    spawn: autoSpawn([0, 0]),
    readStatus: vi.fn((p: string) => (p === WARMUP_STATUS_PATH ? warmupStatus : TERMINAL_SUCCESS)),
    warmup: { buildArgs: (statusPath) => [...argv(statusPath, { evidence: WARMUP_EVIDENCE }), '--warmup-marker'] },
    ...over,
  });
}

// Steam Machine, 2026-09-23: nothing created <bench>/status, rigbench's status writes all failed
// silently, and a run that captured three good passes read back as 'unknown' with a cold warm-up.
describe('startBenchmark — the status directory', () => {
  it('creates the status directory before anything is spawned', async () => {
    const order: string[] = [];
    const ensureDir = vi.fn((d: string) => { order.push(`ensureDir ${d}`); });
    const spawn = autoSpawn([0]);
    const wrapped = vi.fn((...a: Parameters<typeof spawn>) => { order.push('spawn'); return spawn(...a); });
    await startBenchmark(target, fakeDeps({ ensureDir, spawn: wrapped }));
    expect(ensureDir).toHaveBeenCalledWith(STATUS_DIR);
    expect(order[0]).toBe(`ensureDir ${STATUS_DIR}`);
  });

  it('fails the run, spawning nothing, when the directory cannot be created', async () => {
    const spawn = autoSpawn([0]);
    const destroyWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({ ensureDir: () => { throw new Error('EACCES'); }, spawn, destroyWindow }));
    expect(out).toMatchObject({ kind: 'failed' });
    if (out.kind === 'failed') expect(out.error).toMatch(/status file path.*EACCES/);
    expect(spawn).not.toHaveBeenCalled();
    expect(destroyWindow).not.toHaveBeenCalled();
  });
});

describe('startBenchmark — the discarded warm-up pass', () => {
  it('runs NO warm-up and claims no warm cache when none is configured — the pre-existing behaviour, unchanged', async () => {
    const buildArgs = vi.fn((statusPath: string) => argv(statusPath));
    const spawn = autoSpawn([0]);
    const out = await startBenchmark(target, fakeDeps({ buildArgs, spawn }));
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(buildArgs).toHaveBeenCalledWith(STATUS_PATH, { cacheWarmed: false });
    // No warm-up configured: nothing to say about one, rather than a claim it ran cold.
    expect(out.warmup).toBeUndefined();
  });

  it('runs the warm-up FIRST, then the measured pass, and only then claims --cache-warmed', async () => {
    const buildArgs = vi.fn((statusPath: string, o: { cacheWarmed: boolean }) => argv(statusPath, { cacheWarmed: o.cacheWarmed }));
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({ buildArgs, spawn }));
    // The reveal's timeline reads this: the measured passes really did run warm.
    expect(out.warmup).toBe('warm');

    expect(spawn).toHaveBeenCalledTimes(2);
    // First spawn is the warm-up, at its OWN status path; second is the measured run.
    expect(spawn.mock.calls[0][1]).toContain('--warmup-marker');
    expect(spawn.mock.calls[0][1]).toContain(WARMUP_STATUS_PATH);
    expect(spawn.mock.calls[1][1]).toContain(STATUS_PATH);
    expect(buildArgs).toHaveBeenCalledWith(STATUS_PATH, { cacheWarmed: true });
    expect(spawn.mock.calls[1][1]).toContain('--cache-warmed');
  });

  it('gives the warm-up a status path of its OWN — it never writes into the file the measured run is read back from', async () => {
    const spawn = autoSpawn([0, 0]);
    await startBenchmark(target, warmupDeps({ spawn }));
    expect(WARMUP_STATUS_PATH).not.toBe(STATUS_PATH);
    expect(spawn.mock.calls[0][1]).not.toContain(STATUS_PATH);
  });

  it('does NOT recreate the window between the two passes — a live renderer would compete for the very budget being measured', async () => {
    const order: string[] = [];
    const spawn = vi.fn(() => {
      order.push('spawn');
      const child = fakeChild();
      queueMicrotask(() => child.emit('exit', 0, null));
      return child;
    });
    await startBenchmark(target, warmupDeps({
      spawn,
      destroyWindow: () => { order.push('destroy'); },
      createWindow: () => { order.push('create'); },
    }));
    expect(order).toEqual(['destroy', 'spawn', 'spawn', 'create']);
  });

  it('never reports the warm-up\'s own result as the run\'s outcome — a discarded pass stays discarded', async () => {
    // Warm-up succeeded (bundles and all); the MEASURED status file is absent. The honest answer is
    // 'unknown', not the warm-up's success.
    const readStatus = vi.fn((p: string) => (p === WARMUP_STATUS_PATH ? WARMUP_OK : null));
    const out = await startBenchmark(target, warmupDeps({ readStatus }));
    expect(out.kind).toBe('unknown');
  });

  it('clears the warm-up\'s status file once it has been judged', async () => {
    const clearStatus = vi.fn();
    await startBenchmark(target, warmupDeps({ clearStatus }));
    expect(clearStatus.mock.calls.map((c) => c[0])).toContain(WARMUP_STATUS_PATH);
  });
});

describe('startBenchmark — every way a warm-up can fail answers "not warmed", and the measured run still happens', () => {
  const cases: Array<[string, Partial<RunDeps>, StatusSnapshot | null]> = [
    ['the warm-up exits non-zero', { spawn: autoSpawn([1, 0]) }, WARMUP_OK],
    ['the warm-up child emits "error" instead of "exit"', { spawn: autoSpawn([null, 0]) }, WARMUP_OK],
    ['the warm-up wrote no status file at all', {}, null],
    ['the warm-up status is non-terminal (interrupted mid-pass)', {}, { ...WARMUP_OK, terminal: false }],
    ['the warm-up status is terminal but not ok', {}, { ...WARMUP_OK, terminal: true, ok: false }],
    ['the warm-up status belongs to some OTHER run (fails the identity check)', {}, FOREIGN_TERMINAL_SUCCESS],
    ['the warm-up status is a stale run of the SAME game', {}, SAME_RECIPE_STALE_TIMESTAMP],
    ['warmup.buildArgs throws', { warmup: { buildArgs: () => { throw new Error('no dirs'); } } }, WARMUP_OK],
    ['warmup.buildArgs returns an argv that does not reference its own status path', { warmup: { buildArgs: () => argv('/elsewhere.json', { evidence: WARMUP_EVIDENCE }) } }, WARMUP_OK],
    ['warmup.buildArgs returns something that is not an array', { warmup: { buildArgs: () => 'nope' as unknown as string[] } }, WARMUP_OK],
    // Structurally impossible from WarmupDeps.buildArgs (it is never given the option) — pinned so
    // a future miswiring cannot make a throwaway pass import itself as a valid warm one.
    ['warmup.buildArgs itself claims --cache-warmed', { warmup: { buildArgs: (p: string) => argv(p, { cacheWarmed: true, evidence: WARMUP_EVIDENCE }) } }, WARMUP_OK],
    // A degenerate randomId that returns a constant would otherwise have the warm-up write into
    // the very file the measured run is read back from.
    ['the warm-up status path collides with the measured one', { randomId: () => 'r0' }, WARMUP_OK],
    // IMPORTANT 1: the isolation that keeps a discarded COLD pass out of the real evidence store.
    ['the warm-up writes to the measured run\'s --bundles', { warmup: { buildArgs: (p: string) => argv(p, { evidence: { ...WARMUP_EVIDENCE, bundles: MEASURED_EVIDENCE.bundles } }) } }, WARMUP_OK],
    ['the warm-up writes to the measured run\'s --store', { warmup: { buildArgs: (p: string) => argv(p, { evidence: { ...WARMUP_EVIDENCE, store: MEASURED_EVIDENCE.store } }) } }, WARMUP_OK],
  ];

  it.each(cases)('%s -> the measured run goes ahead WITHOUT --cache-warmed', async (_label, over, warmupStatus) => {
    const buildArgs = vi.fn((statusPath: string, o: { cacheWarmed: boolean }) => argv(statusPath, { cacheWarmed: o.cacheWarmed }));
    const spawn = (over.spawn as ReturnType<typeof autoSpawn>) ?? autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({ ...over, spawn, buildArgs }, warmupStatus));

    expect(buildArgs).toHaveBeenCalledWith(STATUS_PATH, { cacheWarmed: false });
    // The measured pass is the LAST spawn, whether or not a warm-up was spawned at all.
    const measured = spawn.mock.calls[spawn.mock.calls.length - 1][1];
    expect(measured).toContain(STATUS_PATH);
    expect(measured).not.toContain('--cache-warmed');
    // ...and the run itself still produced a result — a failed warm-up costs a claim, not a run.
    expect(out.kind).toBe('success');
    // ...and says so, read off the argv actually spawned, so the reveal can caveat the number.
    expect(out.warmup).toBe('cold');
  });
});

describe('startBenchmark — refuses to spawn a run that would claim more than happened', () => {
  it('REFUSES when the argv affirms --cache-warmed but no warm-up completed', async () => {
    const spawn = autoSpawn([1, 0]); // warm-up exits non-zero
    const createWindow = vi.fn();
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      createWindow,
      buildArgs: (statusPath: string) => argv(statusPath, { cacheWarmed: true }),
    }));
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') expect(out.error).toMatch(/cache-warmed/);
    // NOTHING was spawned — not even the warm-up (fix round 1, Important 1+2 reordering). The
    // measured argv is built and guarded BEFORE the warm-up is allowed to run, so an argv that
    // could never honestly be spawned costs the user nothing instead of costing a full warm-up
    // pass first.
    expect(spawn).not.toHaveBeenCalled();
    // ...and the window is restored, so a refusal never strands the user headless.
    expect(createWindow).toHaveBeenCalled();
  });

  it('also refuses when there is no warm-up configured at all and the argv claims one anyway', async () => {
    const spawn = autoSpawn([0]);
    const out = await startBenchmark(target, fakeDeps({
      spawn,
      buildArgs: (statusPath: string) => argv(statusPath, { cacheWarmed: true }),
    }));
    expect(out.kind).toBe('failed');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('does NOT refuse the other way round — a conservative argv only warns, it never throws away a capture', async () => {
    // Warm-up completed, but buildArgs omits the flag. The aggregate is merely marked invalid;
    // discarding minutes of capture over that would cost the user far more than it protects them.
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      buildArgs: (statusPath: string) => argv(statusPath),
    }));
    expect(out.kind).toBe('success');
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe('startBenchmark — the warm-up never breaks the "never rejects" contract', () => {
  it('never rejects when every warm-up-adjacent dep throws', async () => {
    const out = await startBenchmark(target, warmupDeps({
      warmup: { buildArgs: () => { throw new Error('boom'); } },
      writeIntent: () => { throw new Error('boom'); },
      clearStatus: () => { throw new Error('boom'); },
      readStatus: () => { throw new Error('boom'); },
      now: () => { throw new Error('boom'); },
      randomId: (() => { let n = 0; return () => { n += 1; if (n === 2) throw new Error('boom'); return `r${n - 1}`; }; })(),
    }));
    expect(out.kind).toBeDefined();
  });

  it('never rejects when the warm-up spawn throws synchronously — the measured run still goes ahead', async () => {
    let call = 0;
    const spawn = vi.fn(() => {
      call += 1;
      if (call === 1) throw new Error('EACCES');
      const child = fakeChild();
      queueMicrotask(() => child.emit('exit', 0, null));
      return child;
    });
    const out = await startBenchmark(target, warmupDeps({ spawn }));
    expect(out.kind).toBe('success');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('never rejects when the warm-up child unref/pid misbehave', async () => {
    const spawn = vi.fn(() => {
      const child = fakeChild();
      Object.defineProperty(child, 'pid', { get() { throw new Error('nope'); } });
      child.unref = () => { throw new Error('nope'); };
      queueMicrotask(() => child.emit('exit', 0, null));
      return child;
    });
    const out = await startBenchmark(target, warmupDeps({ spawn }));
    expect(out.kind).toBeDefined();
  });
});

describe('startBenchmark — what the intent file says while a warm-up is in flight', () => {
  it('records the WARM-UP child\'s pid against the MEASURED status path, so a crash mid-warm-up reads as in-progress and can never surface the discarded result', async () => {
    const writeIntent = vi.fn();
    await startBenchmark(target, warmupDeps({ writeIntent }));
    const written = writeIntent.mock.calls.map((c) => c[0] as RunIntent | null);
    const withPid = written.filter((i): i is RunIntent => i !== null && typeof i.pid === 'number');
    expect(withPid.length).toBeGreaterThan(0);
    for (const intent of withPid) {
      // Never the warm-up's own status path: reattach() reads intent.statusPath to recover an
      // outcome, and the warm-up's result must never be recoverable as this run's.
      expect(intent.statusPath).toBe(STATUS_PATH);
      expect(intent.statusPath).not.toBe(WARMUP_STATUS_PATH);
    }
  });

  it('INVARIANT holds through the warm-up too: every intent written survives serialization and is accepted back unchanged', async () => {
    const writeIntent = vi.fn();
    await startBenchmark(target, warmupDeps({ writeIntent }));
    for (const intent of writeIntent.mock.calls.map((c) => c[0] as RunIntent | null)) {
      if (intent === null) continue;
      expect(isPersistableIntent(intent)).toBe(true);
      expect(toRunIntent(JSON.parse(JSON.stringify(intent)))).toEqual(intent);
    }
  });

  it('drops the dead warm-up child\'s pid before the measured pass, so liveness is never judged from a finished process', async () => {
    const writeIntent = vi.fn();
    const spawn = autoSpawn([0, 0]);
    await startBenchmark(target, warmupDeps({ writeIntent, spawn }));
    const written = writeIntent.mock.calls.map((c) => c[0] as RunIntent | null);
    // The write immediately BEFORE the measured spawn's own pid update must carry no pid at all.
    const measuredPid = (spawn.mock.results[1].value as RigbenchChild).pid;
    const lastWithPid = [...written].reverse().find((i): i is RunIntent => i !== null && typeof i.pid === 'number');
    expect(lastWithPid?.pid).toBe(measuredPid);
    expect(written.some((i) => i !== null && i.pid === undefined)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// FIX ROUND 1 (rigbench-invocation review), IMPORTANT 2 — the pre-spawn required-flags guard.
//
// The original defect was an argv missing --ladder, built inline in main/index.ts: the one file in
// this feature with no unit tests. rigbench-argv.ts validates its own INPUTS and the contract test
// runs its OUTPUT past a real binary — but neither can see main/index.ts's wiring, which is exactly
// where the defect lived. This guard inspects the bytes about to be spawned, whoever produced them.
// A guard that exists but is not invoked is the failure mode this whole change set is about.
// ---------------------------------------------------------------------------------------------
describe('startBenchmark — refuses an argv rigbench would reject or silently misplace evidence for', () => {
  it.each([
    ['--ladder', 'exit 2, before anything launches'],
    ['--bundles', 'sealed bundles land in the process working directory'],
    ['--store', 'the sqlite index lands in the process working directory'],
    ['--game', 'exit 2'],
    ['--recipes', 'rigbench reads its own built-in recipe dir'],
  ])('refuses to spawn when %s is missing (%s)', async (flag) => {
    const spawn = vi.fn();
    const createWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: (statusPath: string) => {
        const full = argv(statusPath);
        const i = full.indexOf(flag);
        return [...full.slice(0, i), ...full.slice(i + 2)];
      },
      spawn,
      createWindow,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') expect(out.error).toContain(flag);
    expect(createWindow).toHaveBeenCalledTimes(1); // never stranded headless
  });

  it('refuses when a required flag is present but trailing, with no value after it', async () => {
    const spawn = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: (statusPath: string) => [...argv(statusPath).filter((a) => a !== '--ladder' && !a.endsWith('.yaml')), '--ladder'],
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
  });

  it('names EVERY missing flag, not just the first — a wiring edit usually drops more than one', async () => {
    const out = await startBenchmark(target, fakeDeps({
      // The pre-fix argv from main/index.ts, verbatim.
      buildArgs: (statusPath: string) => ['gamerun', '--game', 'alien-isolation', '--status-file', statusPath, '--recipes', '/r'],
      spawn: vi.fn(),
    }));
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') {
      expect(out.error).toContain('--ladder');
      expect(out.error).toContain('--bundles');
      expect(out.error).toContain('--store');
    }
  });

  // Pins the FLAG-INVENTORY branch specifically (fix round 2, Minor 1). The array's indexOf answers
  // correctly for --status-file — so argvTargetsStatusPath, which runs first, PASSES — and throws
  // for every other flag, which is exactly the inventory. Without that asymmetry this would be a
  // duplicate of round 4's test above, passing for its neighbour's reason.
  //
  // CORRECTION (fix round 3, Minor 2): an earlier version of this comment claimed the test reaches
  // `safeMissingRequiredFlags`'s own catch. It does not — `missingRequiredFlags` touches the argv
  // only through `argvFlagValue`, which guards itself and returns undefined, so the throw is
  // swallowed a layer below and every flag reports missing. That IS the behaviour asserted here and
  // it is worth pinning; the wrapper's catch is unreachable defense-in-depth, and its own doc
  // comment now says so.
  it('an argv whose indexOf throws only for the flag INVENTORY fails closed to "everything is missing", never propagates', async () => {
    const hostile = argv(STATUS_PATH);
    Object.defineProperty(hostile, 'indexOf', {
      value: (flag: string) => {
        if (flag === '--status-file') return Array.prototype.indexOf.call(hostile, flag);
        throw new Error('exotic array-like');
      },
    });
    const spawn = vi.fn();
    const createWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({ buildArgs: () => hostile, spawn, createWindow }));
    expect(out.kind).toBe('failed');
    // Every required flag is reported missing — the fail-closed verdict, not a status-path complaint.
    if (out.kind === 'failed') {
      expect(out.error).toContain('--ladder');
      expect(out.error).toContain('--bundles');
      expect(out.error).toContain('--store');
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it('a complete argv is spawned — the guard refuses incompleteness, not everything', async () => {
    const spawn = autoSpawn([0]);
    const out = await startBenchmark(target, fakeDeps({ spawn, readStatus: () => TERMINAL_SUCCESS }));
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toEqual(argv(STATUS_PATH));
    expect(out.kind).toBe('success');
  });
});

// ---------------------------------------------------------------------------------------------
// FIX ROUND 1, IMPORTANT 1 — the warm-up's evidence isolation, ENFORCED rather than documented.
//
// It previously lived entirely in main/index.ts's `argsFor('warmup')`, covered by no test: flipping
// that one word to `argsFor('measured')` would have sealed discarded COLD passes into the real
// bundles/ and index.sqlite — poisoning the evidence the whole product rests on — with every test
// still green. These tests make that flip fail.
// ---------------------------------------------------------------------------------------------
describe('startBenchmark — the warm-up can never write into the real evidence store', () => {
  const collidingCases: Array<[string, { bundles: string; store: string }]> = [
    ['--bundles', { ...WARMUP_EVIDENCE, bundles: MEASURED_EVIDENCE.bundles }],
    ['--store', { ...WARMUP_EVIDENCE, store: MEASURED_EVIDENCE.store }],
    ['both', MEASURED_EVIDENCE],
  ];

  it.each(collidingCases)('SKIPS the warm-up entirely when %s collides with the measured run\'s', async (_label, evidence) => {
    const spawn = autoSpawn([0, 0]);
    const buildArgs = vi.fn((statusPath: string, o: { cacheWarmed: boolean }) => argv(statusPath, { cacheWarmed: o.cacheWarmed }));
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      buildArgs,
      warmup: { buildArgs: (p: string) => argv(p, { evidence }) },
    }));
    // Nothing was warmed up, so nothing may claim it was...
    expect(buildArgs).toHaveBeenCalledWith(STATUS_PATH, { cacheWarmed: false });
    // ...and crucially the warm-up NEVER SPAWNED, so no cold pass ever reached the real store.
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toContain(STATUS_PATH);
    // The measured run still happens — the degradation costs a claim, not the whole benchmark.
    expect(out.kind).toBe('success');
  });

  // FIX ROUND 2, IMPORTANT. Both rows the reviewer probed and confirmed SPAWNING: round 1 put the
  // required-flags guard on the measured branch only, and the isolation check tested INEQUALITY, so
  // an absent flag read as "isolated" (`undefined !== '/real/bundles'`). Both argvs now go through
  // the same gate — guardArgv — so a check added for one pass is a check both passes get.
  const incompleteWarmupCases: Array<[string, string[]]> = [
    ['--bundles and --store', ['--bundles', '--store']],
    ['--bundles', ['--bundles']],
    ['--store', ['--store']],
    ['--ladder', ['--ladder']],
    ['--game', ['--game']],
    ['--recipes', ['--recipes']],
  ];

  it.each(incompleteWarmupCases)(
    'REFUSES TO SPAWN a warm-up argv missing %s — the measured run still goes ahead, uncontaminated',
    async (_label, flags) => {
      const spawn = autoSpawn([0]);
      const buildArgs = vi.fn((statusPath: string, o: { cacheWarmed: boolean }) => argv(statusPath, { cacheWarmed: o.cacheWarmed }));
      const out = await startBenchmark(target, warmupDeps({
        spawn,
        buildArgs,
        warmup: {
          buildArgs: (p: string) => flags.reduce((acc, flag) => {
            const i = acc.indexOf(flag);
            return i === -1 ? acc : [...acc.slice(0, i), ...acc.slice(i + 2)];
          }, argv(p, { evidence: WARMUP_EVIDENCE })),
        },
      }));
      // Missing --bundles/--store would have made rigbench write cold throwaway bundles and a
      // sqlite index into the process CWD; missing --ladder would have made it exit 2 after a full
      // extra game launch. Neither is allowed to spawn at all.
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0][1]).toContain(STATUS_PATH);
      expect(buildArgs).toHaveBeenCalledWith(STATUS_PATH, { cacheWarmed: false });
      expect(out.kind).toBe('success');
    },
  );

  it('still refuses a warm-up argv that points --status-file somewhere else — the gate is shared, not duplicated', async () => {
    const spawn = autoSpawn([0]);
    await startBenchmark(target, warmupDeps({
      spawn,
      warmup: { buildArgs: () => argv('/elsewhere/status.json', { evidence: WARMUP_EVIDENCE }) },
    }));
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  // FIX ROUND 2, MINOR 2 + FIX ROUND 3, MINOR 1. buildArgs is injected and free to return different
  // paths for a different option, so the argv rebuilt WITH --cache-warmed is re-compared against the
  // warm-up's. But this direction (real evidence into the throwaway store) LOSES evidence rather
  // than corrupting it, and by this point the user has already waited through a full warm-up and a
  // game launch — so it falls back to the conservative argv instead of aborting, exactly as every
  // other "we cannot honestly assert this" case in this module does.
  it('a colliding REBUILT argv falls back to the verified conservative one — a completed warm-up never costs the whole run', async () => {
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      // Conservative build is properly isolated; the cache-warmed build is not.
      buildArgs: (statusPath: string, o: { cacheWarmed: boolean }) =>
        argv(statusPath, { cacheWarmed: o.cacheWarmed, evidence: o.cacheWarmed ? WARMUP_EVIDENCE : MEASURED_EVIDENCE }),
    }));
    // The run HAPPENED — that is the whole point of the fallback.
    expect(out.kind).toBe('success');
    expect(spawn).toHaveBeenCalledTimes(2);
    const measured = spawn.mock.calls[1][1];
    // ...with the isolated evidence paths...
    expect(measured[measured.indexOf('--bundles') + 1]).toBe(MEASURED_EVIDENCE.bundles);
    expect(measured[measured.indexOf('--store') + 1]).toBe(MEASURED_EVIDENCE.store);
    // ...and WITHOUT the claim, because the argv that would have carried it was rejected.
    expect(measured).not.toContain('--cache-warmed');
  });

  it('falls back the same way when the cache-warmed rebuild cannot be guarded at all', async () => {
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      buildArgs: (statusPath: string, o: { cacheWarmed: boolean }) => {
        if (o.cacheWarmed) throw new Error('recipe dir vanished');
        return argv(statusPath);
      },
    }));
    expect(out.kind).toBe('success');
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1][1]).toEqual(argv(STATUS_PATH));
  });

  it('falls back when the rebuilt argv is incomplete, rather than losing a capture to a wiring bug', async () => {
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      buildArgs: (statusPath: string, o: { cacheWarmed: boolean }) => {
        const full = argv(statusPath, { cacheWarmed: o.cacheWarmed });
        if (!o.cacheWarmed) return full;
        const i = full.indexOf('--ladder');
        return [...full.slice(0, i), ...full.slice(i + 2)];
      },
    }));
    expect(out.kind).toBe('success');
    expect(spawn.mock.calls[1][1]).toEqual(argv(STATUS_PATH));
  });

  // The fallback must never become a way to smuggle the claim through: it is the argv built with
  // cacheWarmed:false, which guardArgv already refused to let carry --cache-warmed.
  it('the fallback argv can never itself claim --cache-warmed', async () => {
    const spawn = autoSpawn([0, 0]);
    const out = await startBenchmark(target, warmupDeps({
      spawn,
      buildArgs: (statusPath: string, o: { cacheWarmed: boolean }) =>
        o.cacheWarmed
          ? argv(statusPath, { cacheWarmed: true, evidence: WARMUP_EVIDENCE }) // colliding -> rejected
          : argv(statusPath),
    }));
    expect(out.kind).toBe('success');
    expect(spawn.mock.calls[1][1]).not.toContain('--cache-warmed');
  });

  it('runs the warm-up when both are genuinely separate — the guard refuses collision, not warm-ups', async () => {
    const spawn = autoSpawn([0, 0]);
    await startBenchmark(target, warmupDeps({ spawn }));
    expect(spawn).toHaveBeenCalledTimes(2);
    const warmupArgv = spawn.mock.calls[0][1];
    const measuredArgv = spawn.mock.calls[1][1];
    for (const flag of ['--bundles', '--store']) {
      const w = warmupArgv[warmupArgv.indexOf(flag) + 1];
      const m = measuredArgv[measuredArgv.indexOf(flag) + 1];
      expect(w, flag).toBeDefined();
      expect(w, flag).not.toBe(m);
    }
  });

  it('clears the warm-up status file even when it fails the trust check — a discarded pass has no evidence to preserve', async () => {
    const clearStatus = vi.fn();
    await startBenchmark(target, warmupDeps({ clearStatus }, FOREIGN_TERMINAL_SUCCESS));
    expect(clearStatus.mock.calls.map((c) => c[0])).toContain(WARMUP_STATUS_PATH);
  });
});
