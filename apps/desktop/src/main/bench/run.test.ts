import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { startBenchmark, reattach, intentFilePath } from './run';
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

/** A fake spawned child: a real EventEmitter (so `.on('exit', ...)` / `.emit('exit', ...)` behave
 *  exactly like node's ChildProcess) plus the pid/unref surface RigbenchChild declares. */
// `pid: null` (as opposed to omitted/undefined, which triggers the default) means "this fake child
// reports no pid at all" — used by the one test that needs a child indistinguishable from a spawn
// whose ChildProcess.pid comes back undefined.
function fakeChild(pid: number | null = 4242): RigbenchChild & { emit: EventEmitter['emit'] } {
  const ee = new EventEmitter() as unknown as RigbenchChild & EventEmitter;
  if (pid !== null) ee.pid = pid;
  ee.unref = vi.fn();
  return ee;
}

const TERMINAL_SUCCESS: StatusSnapshot = {
  runId: 'gamerun-1',
  phase: 'done',
  terminal: true,
  ok: true,
  events: [
    { at: 't1', kind: 'pass_imported', detail: 'bundle-1' },
    { at: 't2', kind: 'bundle_sealed', detail: 'h'.repeat(64) },
  ],
};

function fakeDeps(over: Partial<RunDeps> = {}): RunDeps {
  return {
    destroyWindow: vi.fn(),
    createWindow: vi.fn(),
    spawn: vi.fn(() => fakeChild()),
    readStatus: vi.fn(() => null),
    readIntent: vi.fn(() => null),
    writeIntent: vi.fn(),
    command: '/home/deck/loadkit/bench/rigbench-0.4.2',
    args: ['gamerun', '--status-file', '/home/deck/loadkit/bench/status.json'],
    statusPath: '/home/deck/loadkit/bench/status.json',
    ...over,
  };
}

describe('intentFilePath', () => {
  it('builds <userData>/loadkit/bench/in-progress.json', () => {
    expect(intentFilePath('/home/deck/.config/Loadkit')).toBe('/home/deck/.config/Loadkit/loadkit/bench/in-progress.json');
  });
});

describe('startBenchmark — sequencing', () => {
  it('destroys the window BEFORE spawning', async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      destroyWindow: () => { order.push('destroy'); },
      spawn: vi.fn((..._args) => { order.push('spawn'); return fakeChild(); }),
    });
    const child = deps.spawn as ReturnType<typeof vi.fn>;
    const promise = startBenchmark(target, deps);
    // startBenchmark runs synchronously up to its first await (waitForExit), so by now spawn has
    // already been called and we can resolve the child to let the promise finish.
    (child.mock.results[0].value as RigbenchChild & EventEmitter).emit('exit', 0, null);
    await promise;
    expect(order).toEqual(['destroy', 'spawn']);
  });

  it('spawns detached with ignored stdio, and unrefs the child', async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    const promise = startBenchmark(target, fakeDeps({ spawn }));
    expect(spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), { detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalled();
    child.emit('exit', 0, null);
    await promise;
  });

  it('never polls while the run is in flight: no setTimeout/setInterval between spawn and child exit', async () => {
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
    const out = await run(() => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }));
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
      runId: 'gamerun-1',
      bundles: [{ runId: 'bundle-1', bundleHash: 'h'.repeat(64) }],
      events: TERMINAL_SUCCESS.events,
    });
  });

  it('surfaces the error and events tail on a terminal failure', async () => {
    const out = await run(() => ({
      runId: 'x', phase: 'failed', terminal: true, ok: false, error: 'launcher never cleared',
      events: [{ at: 't', kind: 'error', detail: 'launcher never cleared' }],
    }));
    expect(out).toEqual({
      kind: 'failed',
      error: 'launcher never cleared',
      events: [{ at: 't', kind: 'error', detail: 'launcher never cleared' }],
    });
  });
});

describe('startBenchmark — run intent', () => {
  it('persists intent (target slug + status path) before destroying the window, then clears it after reading the status file', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(4242);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent, readStatus: () => TERMINAL_SUCCESS }));
    // First call: written before spawn, pid not yet known.
    expect(writeIntent).toHaveBeenNthCalledWith(1, { targetSlug: 'alien-isolation', statusPath: '/home/deck/loadkit/bench/status.json' });
    // Second call: updated with the child's pid once spawn returns.
    expect(writeIntent).toHaveBeenNthCalledWith(2, { targetSlug: 'alien-isolation', statusPath: '/home/deck/loadkit/bench/status.json', pid: 4242 });
    child.emit('exit', 0, null);
    await promise;
    // Final call: cleared once the run is resolved.
    expect(writeIntent).toHaveBeenLastCalledWith(null);
  });

  it('does not write a pid update when the spawned child reports no pid', async () => {
    const writeIntent = vi.fn();
    const child = fakeChild(null);
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), writeIntent }));
    expect(writeIntent).toHaveBeenCalledTimes(1);
    child.emit('exit', 0, null);
    await promise;
    expect(writeIntent).toHaveBeenLastCalledWith(null);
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

  it('recreates the window and returns failed when spawn throws', async () => {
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

  it('never rejects when createWindow throws after the child exits', async () => {
    const child = fakeChild();
    const promise = startBenchmark(target, fakeDeps({
      spawn: vi.fn(() => child),
      createWindow: () => { throw new Error('display gone'); },
      readStatus: () => TERMINAL_SUCCESS,
    }));
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'success' }));
  });

  it('never hangs when the spawned child.on throws instead of registering a listener', async () => {
    const badChild = { pid: 1, unref: vi.fn(), on: () => { throw new Error('not an emitter'); } } as unknown as RigbenchChild;
    const out = await startBenchmark(target, fakeDeps({ spawn: vi.fn(() => badChild) }));
    expect(out.kind).toBe('unknown');
  });

  it('never rejects when child.unref throws', async () => {
    const child = fakeChild();
    (child.unref as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('EPERM'); });
    const promise = startBenchmark(target, fakeDeps({ spawn: vi.fn(() => child), readStatus: () => TERMINAL_SUCCESS }));
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual(expect.objectContaining({ kind: 'success' }));
  });
});

function fakeReattachDeps(over: Partial<ReattachDeps> = {}): ReattachDeps {
  return {
    readIntent: vi.fn(() => null),
    writeIntent: vi.fn(),
    readStatus: vi.fn(() => null),
    isAlive: vi.fn(() => false),
    ...over,
  };
}

const STALE_INTENT: RunIntent = { targetSlug: 'alien-isolation', statusPath: '/home/deck/loadkit/bench/status.json', pid: 4242 };

describe('reattach', () => {
  it('returns null when there is no in-progress run', async () => {
    const out = await reattach(fakeReattachDeps());
    expect(out).toBeNull();
  });

  it('finds an in-progress run after a restart: a terminal status resolves and clears the intent', async () => {
    const writeIntent = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => TERMINAL_SUCCESS,
      writeIntent,
    }));
    expect(out).toEqual(expect.objectContaining({ kind: 'success' }));
    expect(writeIntent).toHaveBeenCalledWith(null);
  });

  it('reports abandoned when the pid is gone and the status is non-terminal, and clears the intent', async () => {
    const writeIntent = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }),
      isAlive: () => false,
      writeIntent,
    }));
    expect(out).toEqual({ kind: 'abandoned' });
    expect(writeIntent).toHaveBeenCalledWith(null);
  });

  it('reports abandoned when the pid is gone and no status file was ever written', async () => {
    const out = await reattach(fakeReattachDeps({ readIntent: () => STALE_INTENT, readStatus: () => null, isAlive: () => false }));
    expect(out).toEqual({ kind: 'abandoned' });
  });

  it('returns null (still unresolved) when the recorded pid is still alive and the run has not reached a terminal state — leaves the intent in place', async () => {
    const writeIntent = vi.fn();
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => ({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }),
      isAlive: () => true,
      writeIntent,
    }));
    expect(out).toBeNull();
    expect(writeIntent).not.toHaveBeenCalled();
  });

  it('treats an intent with no recorded pid (crash before spawn ever returned) as gone, never as alive', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => ({ targetSlug: 'alien-isolation', statusPath: '/x/status.json' }),
      readStatus: () => null,
      isAlive: () => { throw new Error('should not be called with no pid'); },
    }));
    expect(out).toEqual({ kind: 'abandoned' });
  });

  it('never rejects when readIntent throws', async () => {
    const out = await reattach(fakeReattachDeps({ readIntent: () => { throw new Error('corrupt intent file'); } }));
    expect(out).toBeNull();
  });

  it('never rejects when isAlive throws — fails toward abandoned, not toward a stuck phantom run', async () => {
    const out = await reattach(fakeReattachDeps({
      readIntent: () => STALE_INTENT,
      readStatus: () => null,
      isAlive: () => { throw new Error('kill(pid, 0) blew up'); },
    }));
    expect(out).toEqual({ kind: 'abandoned' });
  });
});
