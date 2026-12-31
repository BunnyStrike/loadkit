import type { LifetimeStore } from './lifetime';
export interface RuntimeChild {
  pid?: number;
  once(event: 'spawn' | 'error' | 'exit' | 'close', callback: (...values: unknown[]) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
  unref?(): void;
}
export type BeforeSpawn = () => void | (() => void) | Promise<void | (() => void)>;
export interface LaunchPlan { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv;
  /** Hash of the applied launch profile: the only profile detail allowed in diagnostics. */ profileHash?: string }
export type RuntimeSpawn = (command: string, args: string[], options: {
  cwd: string; env?: NodeJS.ProcessEnv; shell: false; detached: true; stdio: 'ignore';
}) => RuntimeChild;
export type RuntimeDiagnostic = { event: 'spawn' | 'exit' | 'failure'; code: 'started' | 'finished' | 'canceled' | 'spawn-failed' | 'process-error'; exitCode?: number; profileHash?: string };

/** One shared service per application. Leases cover validation, execution and all mutations. */
export function createProcessService(d: { spawn: RuntimeSpawn; lifetime?: LifetimeStore; diagnostic?(event: RuntimeDiagnostic): void;
  /** `anyLaunched` may have changed. */ onLaunchedChanged?(): void }) {
  const active = new Set<string>();
  /** Installations whose game Loadkit itself is launching or running (a subset of `active`). */
  const launched = new Set<string>();
  const changed = () => { try { d.onLaunchedChanged?.(); } catch { /* an observer cannot own lifetime */ } };
  const acquire = async (id: string, launching = false) => {
    if (active.has(id)) throw new Error('This installation is in use.');
    active.add(id); if (launching) { launched.add(id); changed(); }
    const forget = () => { active.delete(id); if (launched.delete(id)) changed(); };
    try {
      const durable = await d.lifetime?.acquire(id); let releasePromise: Promise<void> | undefined;
      return { started: (pid: number | undefined) => durable?.started(pid) ?? Promise.resolve(),
        release: () => releasePromise ??= (async () => { try { await durable?.release(); } finally { forget(); } })() };
    } catch (error) { forget(); throw error; }
  };
  // Never include argv in diagnostics: Epic launches carry one-time auth codes.
  const emit = (event: RuntimeDiagnostic) => { try { d.diagnostic?.(event); } catch { /* diagnostics cannot own lifetime */ } };
  return {
    /** True while Loadkit's own launch of this installation is starting or its game is running. */
    isLaunched: (id: string) => launched.has(id),
    /** True while any game Loadkit itself started is starting or running. */
    anyLaunched: () => launched.size > 0,
    async withMutation<T>(id: string, operation: () => Promise<T>): Promise<T> {
      const lease = await acquire(id); try { return await operation(); } finally { await lease.release(); }
    },
    async launch(id: string, plan: () => Promise<LaunchPlan>, signal?: AbortSignal, beforeSpawn?: BeforeSpawn) {
      const lease = await acquire(id, true);
      try {
        signal?.throwIfAborted();
        let planned = await plan();
        signal?.throwIfAborted();
        let finalGuard: void | (() => void) = undefined;
        if (beforeSpawn) { finalGuard = await beforeSpawn(); planned = await plan(); }
        signal?.throwIfAborted();
        if (typeof finalGuard === 'function') finalGuard();
        const child = d.spawn(planned.command, planned.args, {
          cwd: planned.cwd, ...(planned.env ? { env: planned.env } : {}), shell: false, detached: true, stdio: 'ignore',
        });
        let finish!: () => void;
        const exited = new Promise<void>(resolve => { finish = resolve; });
        await new Promise<void>((resolve, reject) => {
          let started = false, settled = false, startFailed = false;
          let persisted = Promise.resolve();
          const abort = () => { try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch { /* exit remains authoritative */ } };
          const done = (code?: unknown) => {
            if (settled) return;
            settled = true; signal?.removeEventListener('abort', abort);
            // Persistence may fail after exit. Decide the launch outcome only after
            // both facts are known and durable lease cleanup has completed.
            void persisted.catch(() => { startFailed = true; }).then(() => lease.release()).then(() => {
              finish();
              if (!started || startFailed) reject(new Error('The game could not start.'));
            }, () => { finish(); reject(new Error('The game could not start.')); });
            emit({ event: 'exit', code: signal?.aborted ? 'canceled' : 'finished',
              ...(typeof code === 'number' && Number.isSafeInteger(code) ? { exitCode: code } : {}) });
          };
          child.once('spawn', () => { started = true; persisted = lease.started(child.pid); void persisted.then(() => { emit({ event: 'spawn', code: 'started', ...(planned.profileHash ? { profileHash: planned.profileHash } : {}) }); resolve(); }, () => { startFailed = true; if (!settled) abort(); }); });
          child.once('error', () => {
            emit({ event: 'failure', code: started ? 'process-error' : 'spawn-failed' });
            // After spawn, error can mean kill failed; only exit/close releases the lease.
            if (!started) done();
          });
          child.once('exit', done); child.once('close', done);
          signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
        });
        return { exited };
      } catch { await lease.release(); throw new Error('The game could not start.'); }
    },
  };
}
export type ProcessService = ReturnType<typeof createProcessService>;
