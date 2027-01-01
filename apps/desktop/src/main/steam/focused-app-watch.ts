// Tells Loadkit when gamescope's focus changes: the focused app for the Steam Input pin (createSteamInputArbiter), and
// any move for the game gate. One long-running `xprop -spy`: X pushes each change, so nothing is polled and nothing runs
// between changes. The window is watched as well as the app, because a game Loadkit starts itself runs under Loadkit's
// own Steam app: only the window changes when it opens.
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
  /** The focused app or window changed, or may have: `changed` is false when xprop printed the same value again. */
  onMove?(changed: boolean): void;
  /** Whether changes are being heard: true once xprop has answered, false when it exits. */
  onLive?(live: boolean): void;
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
  let live = false;
  const setLive = (next: boolean) => {
    if (next === live) return;
    live = next;
    deps.onLive?.(next);
  };
  const start = () => {
    if (stopped) return;
    let pending = '';
    const values: Record<string, string> = {};
    const running = deps.spawn('xprop', ['-display', deps.display, '-spy', '-root', 'GAMESCOPE_FOCUSED_APP', 'GAMESCOPE_FOCUSED_WINDOW']);
    child = running;
    running.stdout?.on('data', (chunk: Buffer | string) => {
      if (stopped) return;
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        // The same value twice is gamescope writing it again, or a change there and back before xprop could read it.
        const [, name, value] = /^(GAMESCOPE_FOCUSED_(?:APP|WINDOW))\(CARDINAL\) = (.*)$/.exec(line) ?? [];
        if (name) {
          const changed = values[name] !== value;
          values[name] = value!;
          deps.onMove?.(changed);
        }
        // Live only when the window is there to follow: the app alone misses a game Loadkit started.
        if (/^GAMESCOPE_FOCUSED_WINDOW/.test(line)) setLive(line.includes(' = '));
        const app = focusedAppFromLine(line);
        if (app === null || app === last) continue;
        last = app;
        deps.onApp(app);
      }
    });
    running.on('error', (err: Error) => {
      failed = true;
      setLive(false);
      deps.log?.(`focused-app watch could not start xprop: ${String(err)}`);
    });
    running.on('close', () => {
      setLive(false);
      if (stopped || failed) return;
      later(start, RESTART_MS);
    });
  };
  start();
  return () => {
    stopped = true;
    setLive(false);
    child?.kill();
  };
}
