export type { InstallPhase, InstallProgress } from '../../shared/types';
import type { InstallProgress, InstallResult } from '../../shared/types';
import type { AppImageDeps } from './appimage';

export type InstallRunner = 'web' | 'flatpak' | 'appimage' | 'winget' | 'exe' | 'dmg' | 'brew';
export class NotImplementedError extends Error {
  // No platform is hardcoded in the message: the dispatcher (installer/index.ts) throws this
  // for ANY runnerType the registry doesn't know, on ANY platform (e.g. a bad `winget` row
  // on win32) — an operator debugging that must not be told "Linux only", which is exactly
  // the claim this feature exists to make false.
  constructor(what: string) { super(`Not implemented: ${what}`); this.name = 'NotImplementedError'; }
}
// A minimal streaming child handle (injected; production wraps child_process.spawn)
export interface StreamProc {
  onStdout(cb: (chunk: string) => void): void;
  /** A SPAWN-level failure — the binary is missing, EACCES, … — i.e. child_process's `error`
   *  event, not a non-zero exit. Without this channel a missing `flatpak` is indistinguishable
   *  from a failed install: the wrapper used to swallow the error and report a close code.
   *  Node emits `error` AND then `close` for a failed spawn (verified on this machine:
   *  `spawn('definitely-not-real-xyz')` emitted `error ENOENT` then `close -2`), so a runner
   *  should both remember the error and resolve from either callback. */
  onError(cb: (err: Error) => void): void;
  onClose(cb: (code: number | null) => void): void;
}

/** What an injected `run` hands back. This is the shape `child_process.spawnSync` ACTUALLY
 *  returns, not the `{ status }` subset this used to declare:
 *
 *  - `error` is how spawnSync reports a missing binary — it does NOT throw (see proc.ts's
 *    `isMissingBinaryError` for the verification). A type without this field cannot express
 *    "the package manager isn't installed", so the named message could never be produced.
 *  - `stderr` is what spec §5 means by "the runner's own stderr, surfaced — never swallowed".
 *    spawnSync gives a Buffer; a test fake may give a string; a child that never ran has
 *    neither. */
export interface RunResult {
  status: number | null;
  error?: Error;
  stderr?: string | Buffer | null;
}

export type RunFn = (cmd: string, args: string[]) => RunResult;

/** What a runner needs from the host. Injected so every runner is testable by asserting
 *  the command and args handed to a fake — for a package-manager runner, the command
 *  string IS the behaviour. */
export interface RunnerDeps {
  run: RunFn;
  spawnStream: (cmd: string, args: string[]) => StreamProc;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
  home: string; // Used by appImage runner to resolve ~/Applications paths
  env: NodeJS.ProcessEnv; // Used by the winget runner to expand `%VAR%` in a launchTarget —
                          // a user-scoped Windows install has no path valid on two machines.
                          // Required, not optional-with-a-process.env-fallback: a default here
                          // would let a missing wire-up pass typecheck and fail only on Windows.
  onProgress: (p: Omit<InstallProgress, 'id'>) => void;
  appImage: AppImageDeps; // file ops the appimage runner needs (fetch/hash/chmod/etc);
                           // same shape index.ts's InstallerDeps already injects.
}

/** Everything any runner needs about one install source. Package managers read
 *  `installSource` and ignore the rest; appimage needs all three of installSource
 *  (the URL), sha256 and name (to derive ~/Applications/<name>.AppImage); winget
 *  needs launchTarget because winget has no launch verb at all. */
export interface RunnerTarget {
  installSource: string;
  sha256?: string;
  launchTarget?: string;
  name: string;
}

/** One install mechanism. `platforms` is DATA, not a runtime `requireLinux()` check:
 *  the renderer reads it to decide whether an Install button renders at all, so
 *  "not available on macOS" is a fact known before anything is attempted rather than
 *  an error thrown and caught. One declaration serves both the guard and the UI. */
export interface Runner {
  platforms: NodeJS.Platform[];
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean;
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult>;
  uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult>;
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult>;
  launch(target: RunnerTarget, deps: RunnerDeps): void;
}
