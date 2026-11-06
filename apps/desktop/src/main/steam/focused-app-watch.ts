// Tells Loadkit when gamescope's focused app changes, for the Steam Input pin (createSteamInputArbiter). One
// long-running `xprop -spy`: X pushes each change, so nothing is polled and nothing runs between changes.
const RESTART_MS = 5000;

/** The app from an `xprop -spy` line, or null for no app (0), a missing property or anything else. */
export function focusedAppFromLine(line: string): string | null {
  const app = /^GAMESCOPE_FOCUSED_APP\(CARDINAL\) = (\d+)$/.exec(line.trim())?.[1];
  return app && app !== '0' ? app : null;
}

/** The part of a ChildProcess this uses. */
export interface WatchedProcess {
  stdout: NodeJS.ReadableStream | null;
  kill(): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

export interface FocusedAppWatchDeps {
  display: string;
  spawn(file: string, args: string[]): WatchedProcess;
  onApp(app: string): void;
  later?: (fn: () => void, ms: number) => void;
  log?: (message: string) => void;
}

/** Starts watching, and returns what stops it. Restarts xprop if it exits; if it cannot start at all there is
 *  no gamescope to watch on this machine, so it gives up. Never throws. */
export function watchFocusedApp(deps: FocusedAppWatchDeps): () => void {
  const later = deps.later ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms).unref?.());
  let stopped = false;
  let failed = false;
  let child: WatchedProcess | null = null;
  let last: string | null = null;
  const start = () => {
    if (stopped) return;
    let pending = '';
    const running = deps.spawn('xprop', ['-display', deps.display, '-spy', '-root', 'GAMESCOPE_FOCUSED_APP']);
    child = running;
    running.stdout?.on('data', (chunk: Buffer | string) => {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const app = focusedAppFromLine(line);
        if (app === null || app === last) continue;
        last = app;
        deps.onApp(app);
      }
    });
    running.on('error', (err: Error) => {
      failed = true;
      deps.log?.(`focused-app watch could not start xprop: ${String(err)}`);
    });
    running.on('close', () => {
      if (stopped || failed) return;
      later(start, RESTART_MS);
    });
  };
  start();
  return () => {
    stopped = true;
    child?.kill();
  };
}
