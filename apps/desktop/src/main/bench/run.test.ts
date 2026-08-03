import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { startBenchmark, reattach, intentFilePath, uniqueStatusPath, toRunIntent, sweepOrphanedStatusFiles } from './run';
import type { RunDeps, ReattachDeps, RigbenchChild, RunIntent } from './run';
import type { BenchmarkTarget } from '../../shared/bench-types';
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
    buildArgs: vi.fn((statusPath: string) => ['gamerun', '--status-file', statusPath]),
    statusDir: STATUS_DIR,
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
    expect(spawn).toHaveBeenCalledWith('/home/deck/loadkit/bench/rigbench-0.4.2', ['gamerun', '--status-file', STATUS_PATH], { detached: true, stdio: 'ignore' });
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

  it('INVARIANT: every RunIntent object startBenchmark ever passes to writeIntent is itself accepted by toRunIntent — the read-side validator must never reject what the write side produces', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(4242);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent, readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    await promise;
    const written = (writeIntent.mock.calls as Array<[RunIntent | null]>).map((c) => c[0]).filter((v): v is RunIntent => v !== null);
    expect(written.length).toBeGreaterThan(0); // sanity: the run actually wrote something to check
    for (const intent of written) {
      expect(toRunIntent(intent)).toEqual(intent);
    }
  });
});

describe('startBenchmark — buildArgs validation (fix round 2, Important)', () => {
  it('refuses to spawn when the argv from buildArgs does not reference the fresh status path', async () => {
    const spawn = vi.fn();
    const createWindow = vi.fn();
    const out = await startBenchmark(target, fakeDeps({
      buildArgs: () => ['gamerun', '--status-file', '/some/other/path.json'],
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
      buildArgs: (statusPath) => ['gamerun', '--status-file', '/elsewhere/status.json', '--recipe-dir', statusPath],
      spawn,
    }));
    expect(spawn).not.toHaveBeenCalled();
    expect(out.kind).toBe('failed');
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

const STALE_INTENT: RunIntent = {
  targetSlug: 'alien-isolation',
  recipeId: 'alien-isolation',
  statusPath: STATUS_PATH,
  pid: 4242,
  startedAt: NOW_MS,
};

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
    expect(out).toEqual({ status: 'resolved', outcome: expect.objectContaining({ kind: 'success' }) });
    expect(writeIntent).toHaveBeenCalledWith(null);
    expect(clearStatus).toHaveBeenCalledWith(STATUS_PATH);
  });

  it('rejects a stale/foreign terminal snapshot the same way startBenchmark does — resolved but unknown, never a fabricated result', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => FOREIGN_TERMINAL_SUCCESS,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'unknown' } });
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
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'unknown' } });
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
      readStatus: () => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }),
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
      readStatus: () => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }),
      getProcessStartedAt,
      writeIntent,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' } });
    expect(writeIntent).toHaveBeenCalledWith(null);
  });

  it('reports abandoned when the pid is gone (getProcessStartedAt -> null) and the status is non-terminal, clears the intent, and deletes the status file', async () => {
    const writeIntent = vi.fn();
    const clearStatus = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }),
      getProcessStartedAt: () => null,
      writeIntent,
      clearStatus,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' } });
    expect(writeIntent).toHaveBeenCalledWith(null);
    expect(clearStatus).toHaveBeenCalledWith(STATUS_PATH);
  });

  it('reports abandoned when the pid is gone and no status file was ever written', async () => {
    const out = await reattach(fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => null, getProcessStartedAt: () => null }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' } });
  });

  it('treats an intent with no recorded pid/startedAt (crash before spawn ever returned) as gone, never calling getProcessStartedAt', async () => {
    const getProcessStartedAt = vi.fn(() => { throw new Error('should not be called with no pid'); });
    const out = await reattach(fakeReattachDeps({
      readIntent: () => ({ targetSlug: 'alien-isolation', recipeId: 'alien-isolation', statusPath: '/x/status.json' }),
      readStatus: () => null,
      getProcessStartedAt,
    }));
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' } });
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
    expect(out).toEqual({ status: 'resolved', outcome: { kind: 'abandoned' } });
  });
});

describe('sweepOrphanedStatusFiles (fix round 3, Minor)', () => {
  it('deletes every status-*.json file it is told about', () => {
    const clearStatus = vi.fn();
    sweepOrphanedStatusFiles({
      statusDir: STATUS_DIR,
      listStatusFiles: () => ['status-abc123.json', 'status-def456.json'],
      clearStatus,
    });
    expect(clearStatus).toHaveBeenCalledWith(`${STATUS_DIR}/status-abc123.json`);
    expect(clearStatus).toHaveBeenCalledWith(`${STATUS_DIR}/status-def456.json`);
    expect(clearStatus).toHaveBeenCalledTimes(2);
  });

  it('only touches files matching this module\'s own status-*.json naming convention, ignoring anything else in the directory', () => {
    const clearStatus = vi.fn();
    sweepOrphanedStatusFiles({
      statusDir: STATUS_DIR,
      listStatusFiles: () => ['status-abc123.json', 'in-progress.json', 'README.md', '../../etc/passwd'],
      clearStatus,
    });
    expect(clearStatus).toHaveBeenCalledTimes(1);
    expect(clearStatus).toHaveBeenCalledWith(`${STATUS_DIR}/status-abc123.json`);
  });

  it('never throws when listStatusFiles throws', () => {
    const clearStatus = vi.fn();
    expect(() => sweepOrphanedStatusFiles({
      statusDir: STATUS_DIR,
      listStatusFiles: () => { throw new Error('ENOENT'); },
      clearStatus,
    })).not.toThrow();
    expect(clearStatus).not.toHaveBeenCalled();
  });

  it('never throws when an individual clearStatus call throws — keeps sweeping the rest', () => {
    const clearStatus = vi.fn((p: string) => { if (p.includes('abc123')) throw new Error('EACCES'); });
    expect(() => sweepOrphanedStatusFiles({
      statusDir: STATUS_DIR,
      listStatusFiles: () => ['status-abc123.json', 'status-def456.json'],
      clearStatus,
    })).not.toThrow();
    expect(clearStatus).toHaveBeenCalledTimes(2);
  });

  it('does nothing when listStatusFiles does not return an array', () => {
    const clearStatus = vi.fn();
    sweepOrphanedStatusFiles({ statusDir: STATUS_DIR, listStatusFiles: () => null as unknown as string[], clearStatus });
    expect(clearStatus).not.toHaveBeenCalled();
  });
});
