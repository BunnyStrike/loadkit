import { describe, expect, it } from 'vitest';
import { assertLaunchTarget, assertWingetId, expandWindowsVars, wingetRunner } from './winget';
import type { RunResult, RunnerTarget } from './types';

// What `child_process.spawnSync` ACTUALLY returns when the binary is missing — verified on
// this machine (2026-08-09): it does NOT throw, it returns `{ status: null, error: ENOENT }`.
// The previous version of this file built a `run` that THREW, a behaviour the production
// dependency never exhibits, so the named-message test passed against a fake contradicting
// reality while a winget-less PC got "winget install exited null".
const enoent = (): RunResult =>
  ({ status: null, error: Object.assign(new Error('spawn winget ENOENT'), { code: 'ENOENT' }) });

const target = (extra: Partial<RunnerTarget> = {}): RunnerTarget => ({
  installSource: 'Mozilla.Firefox',
  name: 'Firefox',
  ...extra,
});

const fakeDeps = (status: number | null, calls: Array<[string, string[]]> = []) =>
  ({ run: (cmd: string, args: string[]) => { calls.push([cmd, args]); return { status }; } }) as never;

const resultDeps = (result: RunResult) => ({ run: () => result }) as never;

describe('assertWingetId', () => {
  it('accepts a real Publisher.Package id', () => {
    expect(() => assertWingetId('Mozilla.Firefox')).not.toThrow();
  });

  it('accepts a real id whose publisher segment starts with a digit', () => {
    // 7-Zip's real winget id — confirms the leading-alnum (not leading-letter) choice
    // against an actual published id, not just the Publisher.Package shape in the abstract.
    expect(() => assertWingetId('7zip.7zip')).not.toThrow();
  });

  it('rejects an id that could be read as a flag', () => {
    expect(() => assertWingetId('--source')).toThrow(/invalid winget id/);
  });

  it('rejects shell-hostile characters', () => {
    expect(() => assertWingetId('A.B; rm -rf /')).toThrow(/invalid winget id/);
  });
});

describe('wingetRunner', () => {
  it('serves win32 only', () => {
    expect(wingetRunner.platforms).toEqual(['win32']);
  });

  it('detects an installed package by exact id', () => {
    const calls: Array<[string, string[]]> = [];
    expect(wingetRunner.isInstalled(target(), fakeDeps(0, calls))).toBe(true);
    expect(calls[0][0]).toBe('winget');
    expect(calls[0][1]).toContain('-e');           // exact match, or a substring hit lies
    expect(calls[0][1]).toContain('Mozilla.Firefox');
  });

  it('treats a non-zero exit as not installed', () => {
    expect(wingetRunner.isInstalled(target(), fakeDeps(1))).toBe(false);
  });

  it('installs unattended', async () => {
    const calls: Array<[string, string[]]> = [];
    await expect(wingetRunner.install(target(), fakeDeps(0, calls))).resolves.toEqual({ ok: true });
    // Without the agreement flags winget prompts and the install hangs forever with no UI.
    expect(calls[0][1]).toContain('--silent');
    expect(calls[0][1]).toContain('--accept-package-agreements');
  });

  it('surfaces the exit code when an install fails', async () => {
    await expect(wingetRunner.install(target(), fakeDeps(1))).resolves.toMatchObject({ ok: false });
  });

  it("surfaces winget's own stderr, not just the exit code", async () => {
    // Spec §5: "Install fails → The runner's own stderr, surfaced — never swallowed."
    // `winget install exited 1` is not a reason a player can act on.
    await expect(wingetRunner.install(target(), resultDeps({
      status: 1, stderr: Buffer.from('No package found matching input criteria.\n'),
    }))).resolves.toEqual({
      ok: false,
      error: 'winget install exited 1: No package found matching input criteria.',
    });
  });

  it('names a missing winget rather than reporting a generic failure — install', async () => {
    // winget ships with Win10+/11 but is ABSENT on stripped or older builds. A generic
    // "install failed" sends the player hunting; naming it tells them what to fix. The verb
    // RETURNS the named message (rather than throwing it) because Detail renders
    // `result.error` verbatim but funnels a throw through the generic friendlyErrorNote.
    await expect(wingetRunner.install(target(), resultDeps(enoent()))).resolves.toEqual({
      ok: false, error: "Windows Package Manager isn't available on this PC",
    });
  });

  it('names a missing winget rather than silently answering "not installed"', () => {
    expect(() => wingetRunner.isInstalled(target(), resultDeps(enoent()))).toThrow(/Windows Package Manager/);
  });

  it('refuses to answer "not installed" when the probe never produced an exit status', () => {
    // status:null with no ENOENT (killed by a signal, say) is a failure, not a `false`.
    expect(() => wingetRunner.isInstalled(target(), resultDeps({ status: null })))
      .toThrow(/did not run to completion/);
  });

  it('still propagates a `run` that throws outright', () => {
    // spawnSync doesn't throw for ENOENT, but an injected run could throw for other reasons
    // (a bad argument type, a host wrapper). That must not be swallowed into a false.
    const thrower = { run: () => { throw new Error('boom'); } } as never;
    expect(() => wingetRunner.isInstalled(target(), thrower)).toThrow(/boom/);
  });

  it('launches via launchTarget, never by guessing a path', () => {
    // winget has NO launch verb and its metadata does not yield the installed exe path.
    // launchTarget is the only thing that can answer this, which is why the catalog gate
    // makes it required for win32+winget.
    const spawned: Array<[string, string[]]> = [];
    const deps = { spawn: (cmd: string, args: string[]) => { spawned.push([cmd, args]); return {}; }, env: {} } as never;
    wingetRunner.launch(target({ launchTarget: 'C:/Program Files/Mozilla Firefox/firefox.exe' }), deps);
    expect(spawned[0][0]).toBe('C:/Program Files/Mozilla Firefox/firefox.exe');
  });

  it('refuses to launch with no launchTarget rather than guessing', () => {
    const deps = { spawn: () => ({}) } as never;
    expect(() => wingetRunner.launch(target(), deps)).toThrow(/launchTarget/);
  });

  it('spawns the EXPANDED path, never the literal %VAR% string', () => {
    // The whole point: `spawn` here runs without a shell, so CreateProcess receives argv[0]
    // verbatim and does no expansion of its own. Authoring Prism's Windows row is impossible
    // without this — the install is user-scoped, so no absolute path is valid for every player.
    const spawned: string[] = [];
    const deps = {
      spawn: (cmd: string) => { spawned.push(cmd); return {}; },
      env: { LOCALAPPDATA: 'C:\\Users\\james\\AppData\\Local' },
    } as never;
    wingetRunner.launch(
      target({ launchTarget: '%LocalAppData%\\Programs\\PrismLauncher\\prismlauncher.exe', name: 'Prism Launcher' }),
      deps,
    );
    expect(spawned[0]).toBe('C:\\Users\\james\\AppData\\Local\\Programs\\PrismLauncher\\prismlauncher.exe');
  });

  it('applies the shape guard to the EXPANDED value, not the template', () => {
    // Pins the ordering: `%WEIRD%` looks like a fine launchTarget, and only after expansion is
    // it the flag-shaped `-x` that must never become argv[0]. Guarding before expanding would
    // wave this through.
    const spawn = () => { throw new Error('should not spawn'); };
    expect(() => wingetRunner.launch(
      target({ launchTarget: '%WEIRD%' }),
      { spawn, env: { WEIRD: '-x' } } as never,
    )).toThrow(/launchTarget/);
  });

  it('refuses to spawn when the launchTarget names a variable this machine does not set', () => {
    const spawn = () => { throw new Error('should not spawn'); };
    expect(() => wingetRunner.launch(
      target({ launchTarget: '%NO_SUCH_VAR%\\x.exe' }),
      { spawn, env: {} } as never,
    )).toThrow(/NO_SUCH_VAR/);
  });

  it('refuses a flag-shaped or blank launchTarget before spawning it', () => {
    // Every other catalog string reaching a CLI has a shape guard (assertWingetId,
    // assertFlatpakId, assertCaskToken); this one had none.
    const spawn = () => { throw new Error('should not spawn'); };
    for (const bad of ['-x', '   ']) {
      expect(() => wingetRunner.launch(target({ launchTarget: bad }), { spawn, env: {} } as never))
        .toThrow(/launchTarget/);
    }
  });
});

describe('expandWindowsVars', () => {
  // Prism's REAL winget manifest declares
  //   InstallationMetadata.DefaultInstallLocation: '%LocalAppData%\Programs\PrismLauncher'
  // (microsoft/winget-pkgs, manifests/p/PrismLauncher/PrismLauncher/11.0.3), and its binary
  // is named `prismlauncher` (PrismLauncher's own CMakeLists.txt: Launcher_APP_BINARY_NAME).
  // Scope is `user`, so the install path is per-user and the ONLY form authorable in a catalog
  // shared by every player is the `%VAR%` one. CreateProcess does not expand it.
  const env = { LOCALAPPDATA: 'C:\\Users\\james\\AppData\\Local' };

  it('expands the %VAR% form winget itself publishes', () => {
    expect(expandWindowsVars('%LocalAppData%\\Programs\\PrismLauncher\\prismlauncher.exe', env))
      .toBe('C:\\Users\\james\\AppData\\Local\\Programs\\PrismLauncher\\prismlauncher.exe');
  });

  it('matches variable names case-insensitively, as Windows does', () => {
    // winget writes `%LocalAppData%`, `set` prints `LOCALAPPDATA`, and cmd.exe treats them as
    // the same variable. An exact-match lookup would resolve one authored spelling and not the
    // other, which is a silent per-row failure.
    for (const spelling of ['%LocalAppData%', '%localappdata%', '%LOCALAPPDATA%']) {
      expect(expandWindowsVars(`${spelling}\\x.exe`, env)).toBe('C:\\Users\\james\\AppData\\Local\\x.exe');
    }
  });

  it('leaves a path with no variables untouched', () => {
    expect(expandWindowsVars('C:\\Program Files\\Mozilla Firefox\\firefox.exe', env))
      .toBe('C:\\Program Files\\Mozilla Firefox\\firefox.exe');
  });

  it('refuses an unset variable instead of spawning a half-expanded path', () => {
    // Spawning `%NOPE%\x.exe` literally fails with a path nobody can debug from the message.
    expect(() => expandWindowsVars('%NOPE%\\x.exe', env)).toThrow(/NOPE/);
  });

  it('does not re-expand a value that itself contains a percent sign', () => {
    // One pass only: an env value is data, not a template.
    expect(expandWindowsVars('%A%', { A: '%LOCALAPPDATA%', LOCALAPPDATA: 'C:\\nope' })).toBe('%LOCALAPPDATA%');
  });
});

describe('assertLaunchTarget', () => {
  it('accepts a real Windows executable path, spaces and backslashes included', () => {
    expect(() => assertLaunchTarget('C:\\Program Files\\Mozilla Firefox\\firefox.exe', 'Firefox')).not.toThrow();
  });

  it.each([['', 'empty'], ['   ', 'whitespace'], ['--source', 'flag-shaped'], ['C:\\a\u0000b.exe', 'NUL']])(
    'rejects %j (%s)', (bad) => {
      expect(() => assertLaunchTarget(bad, 'Firefox')).toThrow(/launchTarget/);
    });
});
