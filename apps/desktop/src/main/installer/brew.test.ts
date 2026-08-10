import { describe, expect, it } from 'vitest';
import { assertCaskToken, brewRunner } from './brew';
import type { RunResult, Runner, RunnerTarget } from './types';

const target = (extra: Partial<RunnerTarget> = {}): RunnerTarget => ({
  installSource: 'prismlauncher',
  name: 'Prism Launcher',
  ...extra,
});

const fakeDeps = (status: number | null, calls: Array<[string, string[]]> = []) =>
  ({ run: (cmd: string, args: string[]) => { calls.push([cmd, args]); return { status }; } }) as never;

const resultDeps = (result: RunResult) => ({ run: () => result }) as never;

// The real shape `child_process.spawnSync` returns for a missing binary — it does NOT throw
// (verified on this machine, 2026-08-09: threw:false, status:null, error.code:'ENOENT'). This
// is the default state of a fresh Mac: no Homebrew. The old fake here THREW, which production
// never does, so the named-message test guarded nothing.
const enoent = (): RunResult =>
  ({ status: null, error: Object.assign(new Error('spawn brew ENOENT'), { code: 'ENOENT' }) });

describe('assertCaskToken', () => {
  it('accepts a real cask token', () => {
    expect(() => assertCaskToken('prismlauncher')).not.toThrow();
  });

  it('rejects a token that could be read as a flag', () => {
    expect(() => assertCaskToken('--force')).toThrow(/invalid cask token/);
  });
});

describe('brewRunner', () => {
  it('serves darwin only', () => {
    expect(brewRunner.platforms).toEqual(['darwin']);
  });

  it('launches with open -a using launchTarget when given', () => {
    const spawned: Array<[string, string[]]> = [];
    const deps = { spawn: (c: string, a: string[]) => { spawned.push([c, a]); return {}; } } as never;
    brewRunner.launch(target({ launchTarget: 'Prism Launcher' }), deps);
    expect(spawned[0]).toEqual(['open', ['-a', 'Prism Launcher']]);
  });

  it('falls back to the token when no launchTarget is given', () => {
    // A GUESS, and it is wrong whenever the cask's bundle name differs from its token.
    // launchTarget is the override; this fallback only makes the common case work.
    const spawned: Array<[string, string[]]> = [];
    const deps = { spawn: (c: string, a: string[]) => { spawned.push([c, a]); return {}; } } as never;
    brewRunner.launch(target(), deps);
    expect(spawned[0]).toEqual(['open', ['-a', 'prismlauncher']]);
  });

  it('detects an installed cask', () => {
    const calls: Array<[string, string[]]> = [];
    expect(brewRunner.isInstalled(target(), fakeDeps(0, calls))).toBe(true);
    expect(calls[0][0]).toBe('brew');
    expect(calls[0][1]).toContain('--cask');
  });

  it('treats a non-zero exit as not installed', () => {
    expect(brewRunner.isInstalled(target(), fakeDeps(1))).toBe(false);
  });

  it('installs, uninstalls and updates as a cask', async () => {
    const verbs: ReadonlyArray<readonly [keyof Runner & ('install' | 'uninstall' | 'update'), string]> = [
      ['install', 'install'],
      ['uninstall', 'uninstall'],
      ['update', 'upgrade'],
    ];
    for (const [verb, expected] of verbs) {
      const calls: Array<[string, string[]]> = [];
      await expect(brewRunner[verb](target(), fakeDeps(0, calls))).resolves.toEqual({ ok: true });
      expect(calls[0][1][0]).toBe(expected); // `update` maps to brew's `upgrade`
      expect(calls[0][1]).toContain('--cask');
    }
  });

  it('surfaces the exit code when a command fails', async () => {
    await expect(brewRunner.install(target(), fakeDeps(1))).resolves.toMatchObject({ ok: false });
  });

  it("surfaces brew's own stderr, not just the exit code", async () => {
    // Spec §5: the runner's own stderr, surfaced — never swallowed.
    await expect(brewRunner.install(target(), resultDeps({
      status: 1, stderr: 'Error: Cask \'prismlauncher\' is unavailable.\n',
    }))).resolves.toEqual({
      ok: false, error: "brew install exited 1: Error: Cask 'prismlauncher' is unavailable.",
    });
  });

  it('names a missing Homebrew rather than reporting a generic failure — install', async () => {
    // brew is NEVER present on a fresh Mac. A generic "install failed" sends the player
    // hunting; naming it tells them exactly what to do. Returned, not thrown, so the player
    // actually sees it (Detail renders result.error; a throw becomes "Something went wrong").
    await expect(brewRunner.install(target(), resultDeps(enoent()))).resolves.toEqual({
      ok: false, error: "Homebrew isn't installed on this Mac",
    });
  });

  it.each(['uninstall', 'update'] as const)('names a missing Homebrew on %s too', async (verb) => {
    await expect(brewRunner[verb](target(), resultDeps(enoent())))
      .resolves.toEqual({ ok: false, error: "Homebrew isn't installed on this Mac" });
  });

  it('names a missing Homebrew rather than silently answering "not installed"', () => {
    expect(() => brewRunner.isInstalled(target(), resultDeps(enoent()))).toThrow(/Homebrew/);
  });
});
