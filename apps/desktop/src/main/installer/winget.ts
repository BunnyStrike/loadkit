import type { InstallResult } from '../../shared/types';
import type { RunFn, Runner, RunnerDeps, RunnerTarget } from './types';
import { probeInstalled, runVerb } from './proc';

type Run = RunFn;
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

// winget ships with Win10 2004+/Win11 out of the box but is absent on stripped/older builds
// (Server, some enterprise images, older 10 builds). The production `run` is spawnSync, which
// REPORTS a missing binary on the returned object (`{ status: null, error: ENOENT }`) instead
// of throwing — so this is read off the result, never caught. An earlier version of this file
// wrapped `run` in try/catch, which meant the named message below was unreachable and a
// winget-less PC saw "winget install exited null" instead. See proc.ts.
export const WINGET_MISSING = "Windows Package Manager isn't available on this PC";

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
  return probeInstalled('winget list', WINGET_MISSING,
    () => run('winget', ['list', '--id', id, '-e', '--accept-source-agreements']));
}

export function installWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  return Promise.resolve(runVerb('winget install', WINGET_MISSING, () => run('winget', [
    'install', '--id', id, '-e',
    '--silent', '--accept-package-agreements', '--accept-source-agreements',
  ])));
}

export function uninstallWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  return Promise.resolve(runVerb('winget uninstall', WINGET_MISSING,
    () => run('winget', ['uninstall', '--id', id, '-e', '--silent', '--accept-source-agreements'])));
}

export function updateWinget(id: string, run: Run): Promise<InstallResult> {
  assertWingetId(id);
  return Promise.resolve(runVerb('winget upgrade', WINGET_MISSING, () => run('winget', [
    'upgrade', '--id', id, '-e',
    '--silent', '--accept-package-agreements', '--accept-source-agreements',
  ])));
}

// The shape guard every OTHER catalog string reaching a CLI already has (assertWingetId,
// assertFlatpakId, assertCaskToken). launchTarget is a Windows executable PATH, so there is no
// token grammar to match it against — spaces, drive letters, backslashes and `.exe` are all
// legitimate. What it does rule out, and why:
//   - blank/whitespace-only — `spawn('')` is a confusing crash, not a launch;
//   - a leading `-` — the value becomes argv[0]; a flag-shaped one is a mis-authored row;
//   - control characters (NUL, newline, …) — a NUL truncates the path at the syscall boundary,
//     and neither can appear in a real Windows path.
// It is NOT a shell-injection guard and does not pretend to be one: `spawn` here is called
// without `shell`, so the value is an executable path, never a command line.
export function assertLaunchTarget(value: string, name: string): void {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`empty launchTarget for "${name}"`);
  if (trimmed.startsWith('-')) throw new Error(`invalid launchTarget for "${name}": ${value}`);
  // eslint-disable-next-line no-control-regex -- matching control chars is the point
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`invalid launchTarget for "${name}": control character`);
}

// winget publishes install locations in Windows' own `%VAR%` form — Prism's manifest declares
// `InstallationMetadata.DefaultInstallLocation: '%LocalAppData%\Programs\PrismLauncher'` — and for
// a `Scope: user` package that is the ONLY form a shared catalog can author: the absolute path
// contains the player's own username, so no literal string is correct for two machines.
//
// Nothing expands it for us. `spawn` below runs WITHOUT a shell, so the value becomes argv[0] and
// reaches CreateProcess verbatim; cmd.exe is what normally does this substitution and cmd.exe is
// not in the picture. Without this function, authoring a Windows row is impossible: the catalog
// gate requires a launchTarget, and every authorable launchTarget would fail to spawn.
//
// Lookup is case-insensitive because Windows environment variables are: winget's manifests write
// `%LocalAppData%`, `set` prints `LOCALAPPDATA`, and both name the same variable. Substitution is
// a single pass — `String.replace` does not rescan what a callback returns — so an env value that
// happens to contain a percent sign is treated as data, not as a template.
//
// Known limitation, accepted: `%` is a legal character in a Windows filename, so a path that
// contains a matched PAIR of them (`C:\50%\75%\app.exe`) is indistinguishable from a variable
// reference and this throws "environment variable this machine does not set: %\75%". That is a
// loud, readable failure at launch rather than a silent wrong path, and no real install location
// looks like it — winget's own manifests use the `%VAR%` convention precisely because it is
// unambiguous in practice. If one ever does, the fix is an escape (`%%`), not a looser regex.
export function expandWindowsVars(value: string, env: NodeJS.ProcessEnv): string {
  const byLowerName = new Map<string, string>();
  for (const [name, v] of Object.entries(env)) {
    if (v !== undefined) byLowerName.set(name.toLowerCase(), v);
  }
  return value.replace(/%([^%]+)%/g, (_whole, name: string) => {
    const resolved = byLowerName.get(name.toLowerCase());
    if (resolved === undefined) {
      throw new Error(`launchTarget names an environment variable this machine does not set: %${name}%`);
    }
    return resolved;
  });
}

// winget has NO launch verb (unlike flatpak's `flatpak run` or an AppImage's own binary),
// and neither `winget list --details` nor its manifest exposes the installed executable's
// path in a form we could reliably resolve. Guessing (e.g. a Program Files path built from
// the package name) produces a wrong-or-missing exe as often as a right one, so this refuses
// rather than guess. `target.launchTarget` is the only trustworthy source of that path; the
// catalog gate (Task 6) makes it required for win32+winget so this throw is unreachable
// through the admin — it only fires if a caller bypasses that gate.
export function launchWinget(target: RunnerTarget, spawn: Spawn, env: NodeJS.ProcessEnv): void {
  if (!target.launchTarget) {
    throw new Error(`winget has no launch verb; target.launchTarget is required to launch "${target.name}"`);
  }
  // Expand BEFORE the shape guard so the guard inspects the string that is actually spawned,
  // not a template that only looks well-formed.
  const resolved = expandWindowsVars(target.launchTarget, env);
  assertLaunchTarget(resolved, target.name);
  const child = spawn(resolved, [], { detached: true, stdio: 'ignore' });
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
    launchWinget(target, deps.spawn, deps.env);
  },
};
