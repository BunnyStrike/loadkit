import type { InstallResult } from '../../shared/types';
import type { Runner, RunnerDeps, RunnerTarget } from './types';

type Run = (cmd: string, args: string[]) => { status: number | null };
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

// Guards against argument injection: a cask token that starts with `-` could be smuggled in
// as a flag to the `brew` CLI. Verified against Homebrew's own Cask Cookbook token-naming
// rules (docs.brew.sh/Cask-Cookbook, "Converting the simplified name to a token"): lower
// case, hyphens (spaces/underscores collapse to hyphens, leading/trailing hyphens dropped),
// digits, and — for versioned/alternate-channel casks — an `@<suffix>` (e.g.
// `eclipse-java@2023-03`). So the shape is kebab-case alnum, optionally followed by `@` and
// more kebab-case alnum.
export function assertCaskToken(token: string): void {
  if (!/^[a-z0-9][a-z0-9-]*(@[a-z0-9][a-z0-9.-]*)?$/.test(token)) {
    throw new Error(`invalid cask token: ${token}`);
  }
}

// Homebrew is NEVER preinstalled on macOS — it's the default state of a fresh Mac, not an
// edge case. deps.run throws ENOENT in that case; without this, the player just sees
// "install failed" with no idea a whole package manager is missing.
function isMissingBrewError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' || /\bENOENT\b/.test(String(err));
}

function runBrew(run: Run, args: string[]): { status: number | null } {
  try {
    return run('brew', args);
  } catch (err) {
    if (isMissingBrewError(err)) {
      throw new Error("Homebrew isn't installed on this Mac");
    }
    throw err;
  }
}

// Verified live against Homebrew 6.0.5 (`brew help install|list|upgrade|uninstall`, run
// directly on this Mac — the same machine this runner ships on) and against
// docs.brew.sh/Cask-Cookbook for token naming:
// - `--cask`/`--casks` is the correct modern flag on all four verbs ("Treat all named
//   arguments as casks" / "List only casks, or treat all named arguments as casks"). The
//   long-deprecated `brew cask install` subcommand form is NOT used anywhere here.
// - `brew list --cask <token>` exits 0 when installed and 1 both when the cask is present
//   but not installed under that name AND when the token is unknown entirely — confirmed by
//   running it against an installed cask (`ghostty`, exit 0) and an invalid token
//   (`nonexistent-cask-xyz-123`, exit 1, "Cask ... is unavailable"). Either way, non-zero
//   correctly means "not installed" for our purposes.
// - `brew upgrade --cask <token>` needs NO extra flag to act correctly on an
//   already-current cask: run live against `ghostty` (already at latest), it printed
//   "Warning: Not upgrading ghostty, the latest version is already installed" and exited 0
//   — a no-op success, not a failure. So `update` mapping to plain `upgrade` is correct as
//   the brief's test expects.
// - `install`/`upgrade` document `-y`/`--no-ask`/`--yes` ("Ask mode is the default")
//   but a live, no-TTY `brew install --cask font-hack-nerd-font` and
//   `brew uninstall --cask font-hack-nerd-font` (a small, easily-reverted font cask,
//   installed and removed as part of this verification) completed with NO prompt and exit
//   0 either way. We still pass `--no-ask` on install/upgrade defensively — it's documented
//   as valid, costs nothing, and guards against "ask mode" becoming default-blocking in a
//   future Homebrew version. `uninstall` has no such flag (confirmed: not in its help
//   output) so none is passed.
//
// Task 9 re-ran the full lifecycle (list/install/list/upgrade/uninstall/list) against
// Homebrew 6.0.15 using the actual cask this feature ships for — `prismlauncher` — not just
// the throwaway casks above. Every verb matched what's documented here: install/uninstall/
// upgrade all exited 0, `upgrade` on an already-current cask was the same no-op-success as
// ghostty, and the post-uninstall `list --cask` again exited 1 with no leftover app in
// /Applications or Caskroom. The one thing that did NOT hold for prismlauncher is `launch`
// (see the comment on launchBrew below) — the CLI verbs are fine, the display-name guess isn't.

export function isBrewInstalled(token: string, run: Run): boolean {
  assertCaskToken(token);
  return runBrew(run, ['list', '--cask', token]).status === 0;
}

export function installBrew(token: string, run: Run): Promise<InstallResult> {
  assertCaskToken(token);
  const r = runBrew(run, ['install', '--cask', token, '--no-ask']);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `brew install exited ${r.status}` });
}

export function uninstallBrew(token: string, run: Run): Promise<InstallResult> {
  assertCaskToken(token);
  const r = runBrew(run, ['uninstall', '--cask', token]);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `brew uninstall exited ${r.status}` });
}

export function updateBrew(token: string, run: Run): Promise<InstallResult> {
  assertCaskToken(token);
  // `update` maps to brew's own `upgrade` verb — brew has no separate "update this one
  // package" command; `upgrade <token>` is scoped to just that cask.
  const r = runBrew(run, ['upgrade', '--cask', token, '--no-ask']);
  return Promise.resolve(r.status === 0 ? { ok: true } : { ok: false, error: `brew upgrade exited ${r.status}` });
}

// `open -a <name>` resolves by app/display name via macOS LaunchServices, not by cask
// token. `target.launchTarget` is the trustworthy override; when absent we fall back to
// `target.installSource` (the cask token) as a GUESS. Task 9's hardware verification proved
// the guess is WRONG for prismlauncher itself — the exact cask this feature ships for
// first: `open -a prismlauncher` fails ("Unable to find application named 'prismlauncher'",
// exit 1) because the cask's real bundle name is "Prism Launcher" (with a space), while
// `open -a "Prism Launcher"` correctly resolves and launches it. (An earlier version of this
// comment claimed the opposite — that prismlauncher was a case where the guess worked. It
// was never run; this is the corrected, verified account.) Tokens are kebab-cased and bundle
// names often are not, so the guess being wrong is the common case, not the exception. Unlike
// winget (which refuses outright when it has no reliable path), we fall back rather than
// throw: a guess that's sometimes right still beats no launch capability at all. But this
// means Prism's own catalog source entry (authored separately, after this ships) MUST set
// `launchTarget: "Prism Launcher"` — leaving it unset will silently break the Play button.
export function launchBrew(target: RunnerTarget, spawn: Spawn): void {
  const appName = target.launchTarget ?? target.installSource;
  const child = spawn('open', ['-a', appName], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] brew launch failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}

// brew only ever needs `installSource` (the cask token) and, for launch, the optional
// `launchTarget` override; sha256 doesn't apply to a package manager.
export const brewRunner: Runner = {
  platforms: ['darwin'],
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean {
    return isBrewInstalled(target.installSource, deps.run);
  },
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return installBrew(target.installSource, deps.run);
  },
  uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return uninstallBrew(target.installSource, deps.run);
  },
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return updateBrew(target.installSource, deps.run);
  },
  launch(target: RunnerTarget, deps: RunnerDeps): void {
    launchBrew(target, deps.spawn);
  },
};
