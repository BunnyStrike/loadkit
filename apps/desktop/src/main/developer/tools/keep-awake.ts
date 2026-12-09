/** The slice of a child process keep-awake needs, injectable for tests. */
export interface InhibitChild {
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
}

export interface KeepAwakeDeps {
  spawn: (file: string, args: string[]) => InhibitChild;
  /** Electron's powerSaveBlocker: a second hold that also works where systemd-inhibit is missing. */
  blocker: { start: () => number; stop: (id: number) => void };
  onChanged: () => void;
  log: (m: string) => void;
}

/** The inhibitor: logind won't sleep or idle-suspend while this child lives. It is a child of
 *  Loadkit, so it ends when Loadkit does, even after a crash. */
export const INHIBIT_ARGS = ['--what=sleep:idle', '--who=Loadkit', '--why=Developer mode: keep awake', '--mode=block', 'sleep', 'infinity'];

export function createKeepAwake(deps: KeepAwakeDeps) {
  let child: InhibitChild | undefined;
  let blockerId: number | undefined;
  let error: string | undefined;

  const stopChild = (): void => {
    const c = child;
    child = undefined;
    try { c?.kill('SIGTERM'); } catch { /* already gone */ }
  };

  return {
    start(): void {
      if (child || blockerId !== undefined) return;
      error = undefined;
      try { blockerId = deps.blocker.start(); } catch { blockerId = undefined; }
      try {
        const c = deps.spawn('systemd-inhibit', INHIBIT_ARGS);
        child = c;
        c.once('error', () => {
          if (child !== c) return;
          child = undefined;
          error = blockerId === undefined ? "Couldn't hold sleep off on this machine." : undefined;
          deps.log('[developer] systemd-inhibit failed to start');
          deps.onChanged();
        });
        c.once('exit', () => {
          if (child !== c) return;
          child = undefined;
          if (blockerId === undefined) error = 'Keep awake stopped unexpectedly.';
          deps.onChanged();
        });
      } catch {
        child = undefined;
        if (blockerId === undefined) error = "Couldn't hold sleep off on this machine.";
      }
      deps.onChanged();
    },
    stop(): void {
      stopChild();
      if (blockerId !== undefined) { try { deps.blocker.stop(blockerId); } catch { /* gone */ } blockerId = undefined; }
      error = undefined;
      deps.onChanged();
    },
    state(): { active: boolean; error?: string } {
      const active = child !== undefined || blockerId !== undefined;
      return { active, ...(error ? { error } : {}) };
    },
  };
}
export type KeepAwake = ReturnType<typeof createKeepAwake>;
