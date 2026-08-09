import type { InstallResult } from '../../shared/types';
import type { Runner, RunnerDeps, RunnerTarget } from './types';

type Run = (cmd: string, args: string[]) => { status: number | null };
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

// Guards against argument injection: a winget id that starts with `-` (or contains
// shell-hostile characters) could be smuggled in as a flag to the `winget` CLI. Verified
// against winget-cli's own manifest schema for PackageIdentifier (schemas/JSON/manifests/
// v1.6.0/manifest.singleton.1.6.0.json): 1-8 dot-separated segments, each 1-32 chars,
// excluding whitespace/`\`/`/`/`:`/`*`/`?`/`"`/`<`/`>`/`|`/control chars — real ids can
// start with a digit (e.g. `7zip.7zip`), so the leading character is alnum, not letter-only
// like assertFlatpakId. This is narrower than the real grammar (real ids may contain a few
// extra punctuation characters we don't allow, e.g. `!`), which is fine: every published id
// we need to support is Publisher.Package using [A-Za-z0-9_.+-], and narrower only means we
// reject a theoretical id we'll never actually ship, never a real one.
export function assertWingetId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(id)) throw new Error(`invalid winget id: ${id}`);
}

// winget ships with Win10 2004+/Win11 out of the box but is absent on stripped/older
// builds (Server, some enterprise images, older 10 builds). deps.run throws ENOENT in that
// case; without this, the player just sees "install failed" with no idea why.
function isMissingWingetError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' || /\bENOENT\b/.test(String(err));
}

function runWinget(run: Run, args: string[]): { status: number | null } {
  try {
    return run('winget', args);
  } catch (err) {
    if (isMissingWingetError(err)) {
      throw new Error("Windows Package Manager isn't available on this PC");
    }
    throw err;
  }
}

// Verified against Microsoft's winget CLI docs (learn.microsoft.com/windows/package-manager/winget):
// - `-e`/`--exact` exists on install/list/uninstall/upgrade — "Uses the exact string in the
//   query... It will not use the default behavior of a substring." Required: a bare substring
//   query would let "Firefox" match unrelated packages, or report installed=true on a lookalike.
// - `-h`/`--silent` exists on install/uninstall/upgrade — "Runs the installer in silent mode.
//   This suppresses all UI." We pass the long form `--silent` (the short form `-h` collides
//   with nothing here, but the long form keeps the command self-documenting and avoids the
//   `-h`/`--help` gotcha other CLIs use `-h` for).
// - `--accept-package-agreements` (install/upgrade only — not a valid option on
//   uninstall/list) and `--accept-source-agreements` (install/list/uninstall/upgrade) exist
//   and are documented as suppressing the interactive agreement prompts "which can be
//   beneficial when scripting". Without them winget blocks on a prompt with no UI to answer
//   it, so an unattended run hangs forever — confirmed on the install and upgrade doc pages.
// `winget list --id <id> -e` returning a non-zero exit for "no packages found" (rather than
// exit 0 with empty output) is confirmed against winget-cli's own return-code table:
// APPINSTALLER_CLI_ERROR_NO_APPLICATIONS_FOUND (0x8A150014) is a non-zero process exit code.

export function isWingetInstalled(id: string, run: Run): boolean {
  assertWingetId(id);
  return runWinget(run, ['list', '--id', id, '-e', '--accept-source-agreements']).status === 0;
}

export function installWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  const r = runWinget(run, [
    'install', '--id', id, '-e',
    '--silent', '--accept-package-agreements', '--accept-source-agreements',
  ]);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `winget install exited ${r.status}` });
}

export function uninstallWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  const r = runWinget(run, ['uninstall', '--id', id, '-e', '--silent', '--accept-source-agreements']);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `winget uninstall exited ${r.status}` });
}

export function updateWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  const r = runWinget(run, [
    'upgrade', '--id', id, '-e',
    '--silent', '--accept-package-agreements', '--accept-source-agreements',
  ]);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `winget upgrade exited ${r.status}` });
}

// winget has NO launch verb (unlike flatpak's `flatpak run` or an AppImage's own binary),
// and neither `winget list --details` nor its manifest exposes the installed executable's
// path in a form we could reliably resolve. Guessing (e.g. a Program Files path built from
// the package name) produces a wrong-or-missing exe as often as a right one, so this refuses
// rather than guess. `target.launchTarget` is the only trustworthy source of that path; the
// catalog gate (Task 6) makes it required for win32+winget so this throw is unreachable
// through the admin — it only fires if a caller bypasses that gate.
export function launchWinget(target: RunnerTarget, spawn: Spawn): void {
  if (!target.launchTarget) {
    throw new Error(`winget has no launch verb; target.launchTarget is required to launch "${target.name}"`);
  }
  const child = spawn(target.launchTarget, [], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] winget launch failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}

// winget only ever needs `installSource` (the id) and, for launch, `launchTarget`; sha256
// doesn't apply to a package manager.
export const wingetRunner: Runner = {
  platforms: ['win32'],
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean {
    return isWingetInstalled(target.installSource, deps.run);
  },
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return installWinget(target.installSource, deps.run);
  },
  uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return uninstallWinget(target.installSource, deps.run);
  },
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return updateWinget(target.installSource, deps.run);
  },
  launch(target: RunnerTarget, deps: RunnerDeps): void {
    launchWinget(target, deps.spawn);
  },
};
