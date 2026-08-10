import type { InstallResult } from '../../shared/types';
import type { InstallProgress, RunFn, StreamProc, Runner, RunnerDeps, RunnerTarget } from './types';
import { parseFlatpakProgress } from './progress';
import { isMissingBinaryError, probeInstalled, runVerb } from './proc';

type Run = RunFn;
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

// flatpak is preinstalled on SteamOS and Bazzite but is NOT universal on Linux — Arch, a
// minimal Debian and plenty of other desktops ship without it. It gets the same named message
// the other package managers do, for the same reason: "flatpak install exited -2" tells a
// player nothing about what to fix. (Same mechanism as winget/brew — spawnSync reports a
// missing binary on the RESULT, and child_process.spawn reports it on the `error` event, which
// StreamProc now carries. See proc.ts.)
export const FLATPAK_MISSING = "Flatpak isn't installed on this system";

// Guards against argument injection: a flatpak id that starts with `-` (or contains
// shell-hostile characters) could be smuggled in as a flag to the `flatpak` CLI. A valid
// reverse-DNS flatpak id can only ever contain these characters and can't start with `-`.
export function assertFlatpakId(id: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(id)) throw new Error(`invalid flatpak id: ${id}`);
}

export function isFlatpakInstalled(id: string, run: Run): boolean {
  assertFlatpakId(id);
  return probeInstalled('flatpak info', FLATPAK_MISSING, () => run('flatpak', ['info', '--', id]));
}

export const FLATHUB_REMOTE = 'flathub';
export const FLATHUB_REPO_URL = 'https://dl.flathub.org/repo/flathub.flatpakrepo';

// VERIFIED ON HARDWARE 2026-08-10 (Steam Machine, stock SteamOS) — this is not a theoretical
// hardening. `flatpak remotes --user` was EMPTY while `--system` listed flathub, and the
// install this runner issues failed outright:
//
//     flatpak install --user -y flathub -- org.prismlauncher.PrismLauncher
//     error: No remote refs found for ‘flathub’           (exit 1)
//
// A `--user` install cannot resolve a remote that only exists in the system installation, so
// EVERY flatpak install failed on the exact device this runner was written for. Adding the
// remote to the user installation first fixed it ("Installation complete.", exit 0).
//
// Why not just drop `--user`: SteamOS's root filesystem is immutable and a system install
// needs privileges Loadkit does not have and should not ask for. `--user` is correct; the
// missing step was the remote.
//
// `--if-not-exists` makes this safe to run on every install — a no-op when the remote is
// already there, so there is no "have we done this yet" state to track or get wrong.
export function ensureFlathubRemote(run: Run): InstallResult {
  return runVerb('flatpak remote-add', FLATPAK_MISSING, () => run('flatpak', [
    'remote-add', '--user', '--if-not-exists', FLATHUB_REMOTE, FLATHUB_REPO_URL,
  ]));
}

export function installFlatpak(
  id: string,
  spawnStream: (cmd: string, args: string[]) => StreamProc,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
  run: Run,
): Promise<InstallResult> {
  assertFlatpakId(id);
  // Before the install, never after: without the remote the install cannot resolve `flathub`
  // at all, so a failure here means the install would certainly fail too — reporting the
  // remote error is more useful than the install's downstream "No remote refs found".
  const remote = ensureFlathubRemote(run);
  if (!remote.ok) return Promise.resolve(remote);

  return new Promise((resolve) => {
    const proc = spawnStream('flatpak', ['install', '--user', '-y', FLATHUB_REMOTE, '--', id]);
    // Remembered rather than resolved-and-forgotten: Node emits `error` and THEN `close` for a
    // failed spawn, so the close handler must know an error already happened or it would report
    // the exit code (-2 on this machine) as an ordinary install failure. Resolving here as well
    // is belt-and-braces for any host where `close` never arrives — the first resolve wins.
    let spawnError: Error | null = null;
    proc.onError((err) => {
      spawnError = err;
      resolve(spawnFailure(err));
    });
    proc.onStdout((chunk) => {
      const pct = parseFlatpakProgress(chunk);
      if (pct !== null) onProgress({ phase: 'install', percent: pct, line: chunk });
    });
    proc.onClose((code) => {
      if (spawnError) return resolve(spawnFailure(spawnError));
      resolve(code === 0 ? { ok: true } : { ok: false, error: `flatpak install exited ${code}` });
    });
  });
}

function spawnFailure(err: Error): InstallResult {
  return isMissingBinaryError(err)
    ? { ok: false, error: FLATPAK_MISSING }
    : { ok: false, error: `flatpak install failed: ${err.message}` };
}

export function uninstallFlatpak(id: string, run: Run): InstallResult {
  assertFlatpakId(id);
  return runVerb('flatpak uninstall', FLATPAK_MISSING,
    () => run('flatpak', ['uninstall', '--user', '-y', '--', id]));
}

export function updateFlatpak(id: string, run: Run): InstallResult {
  assertFlatpakId(id);
  return runVerb('flatpak update', FLATPAK_MISSING,
    () => run('flatpak', ['update', '--user', '-y', '--', id]));
}

export function runFlatpak(id: string, spawn: Spawn): void {
  assertFlatpakId(id);
  const child = spawn('flatpak', ['run', '--', id], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] flatpak run failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}

// flatpak only ever needs one value — the id — so every verb just reads `target.installSource`
// and ignores the rest of RunnerTarget (sha256/launchTarget don't apply to a package manager).
export const flatpakRunner: Runner = {
  platforms: ['linux'],
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean {
    return isFlatpakInstalled(target.installSource, deps.run);
  },
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return installFlatpak(target.installSource, deps.spawnStream, deps.onProgress, deps.run);
  },
  uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return Promise.resolve(uninstallFlatpak(target.installSource, deps.run));
  },
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    // Not `async`: assertFlatpakId (inside updateFlatpak) must throw synchronously on a
    // bad id, same as uninstall — an async fn would turn that into a rejected promise instead.
    return Promise.resolve(updateFlatpak(target.installSource, deps.run));
  },
  launch(target: RunnerTarget, deps: RunnerDeps): void {
    runFlatpak(target.installSource, deps.spawn);
  },
};
