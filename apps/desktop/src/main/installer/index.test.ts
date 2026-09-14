import { describe, it, expect, vi } from 'vitest';
import { createInstaller, resolveSource } from './index';
import { NotImplementedError } from './types';

describe('resolveSource', () => {
  const entry = { id: 'x', name: 'X', sources: [
    { platform: 'linux',  runnerType: 'flatpak', installSource: 'org.x.Y' },
    { platform: 'darwin', runnerType: 'brew',    installSource: 'x' },
  ] } as never;

  it('picks the source matching this platform', () => {
    expect(resolveSource(entry, 'darwin')?.runnerType).toBe('brew');
  });

  it('returns undefined when no source serves this platform', () => {
    // NOT a throw. The renderer reads this to decide whether a button renders at all;
    // an exception would force every caller into a try/catch to ask a question.
    expect(resolveSource(entry, 'win32')).toBeUndefined();
  });

  it('takes the FIRST match when a platform has two sources', () => {
    // Order is editorial and visible in the admin. Inventing a precedence rule
    // (e.g. "flatpak beats appimage") would be a hidden policy the operator cannot see.
    const two = { sources: [
      { platform: 'linux', runnerType: 'flatpak',  installSource: 'first' },
      { platform: 'linux', runnerType: 'appimage', installSource: 'second' },
    ] } as never;
    expect(resolveSource(two, 'linux')?.installSource).toBe('first');
  });

  it('returns undefined for an entry with no sources at all', () => {
    expect(resolveSource({ id: 'w', name: 'W', url: 'https://x' } as never, 'linux')).toBeUndefined();
  });
});

describe('installer dispatch', () => {
  const calls: Array<[string, string[]]> = [];
  const deps = {
    platform: 'win32' as NodeJS.Platform,
    home: '/home/x',
    env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' },
    run: (cmd: string, args: string[]) => { calls.push([cmd, args]); return { status: 0 }; },
    spawnStream: () => ({ onStdout() {}, onClose(cb: (c: number | null) => void) { cb(0); } }),
    spawn: () => ({}),
    appImage: {
      fetch: vi.fn(), ensureDir: vi.fn(), writeChunk: vi.fn(), chmod: vi.fn(), remove: vi.fn(),
      exists: vi.fn(() => false), rename: vi.fn(), createHash: vi.fn(() => ({ update: vi.fn(), digest: vi.fn(() => '') })),
    },
    emit: () => {},
  } as never;

  const winEntry = { id: 'ff', name: 'Firefox', sources: [
    { platform: 'win32', runnerType: 'winget', installSource: 'Mozilla.Firefox', launchTarget: 'C:/ff.exe' },
  ] } as never;

  it('installs through the runner for this platform', async () => {
    calls.length = 0;
    const res = await createInstaller(deps).install(winEntry);
    expect(res).toEqual({ ok: true });
    expect(calls[0][0]).toBe('winget');
  });

  it('throws NotImplementedError for a runnerType the registry does not know', async () => {
    const bogus = { id: 'b', name: 'B', sources: [
      { platform: 'win32', runnerType: 'carrier-pigeon', installSource: 'x' },
    ] } as never;
    await expect(createInstaller(deps).install(bogus)).rejects.toThrow(NotImplementedError);
  });

  it('reports not-available rather than throwing when no source matches', async () => {
    // The whole point of the change: on a Mac, a Linux-only app is a KNOWN STATE, not an
    // error. Throwing here would force the renderer to try-and-catch to ask a question it
    // should be able to answer from data before rendering a button at all.
    const linuxOnly = { id: 'l', name: 'L', sources: [
      { platform: 'linux', runnerType: 'flatpak', installSource: 'org.x.Y' },
    ] } as never;
    const macDeps = { ...(deps as object), platform: 'darwin' } as never;
    const res = await createInstaller(macDeps).install(linuxOnly);
    expect(res).toMatchObject({ ok: false });
    expect((res as { error?: string }).error).toMatch(/not available/i);
  });

  it('passes launchTarget through to the runner', () => {
    const spawned: Array<[string, string[]]> = [];
    const d = { ...(deps as object), spawn: (c: string, a: string[]) => { spawned.push([c, a]); return {}; } } as never;
    createInstaller(d).launch(winEntry);
    expect(spawned[0][0]).toBe('C:/ff.exe');
  });

  it('isInstalled returns false (never throws) when no source matches this platform', () => {
    const linuxOnly = { id: 'l', name: 'L', sources: [
      { platform: 'linux', runnerType: 'flatpak', installSource: 'org.x.Y' },
    ] } as never;
    const macDeps = { ...(deps as object), platform: 'darwin' } as never;
    expect(createInstaller(macDeps).isInstalled(linuxOnly)).toBe(false);
  });

  it('uninstall reports not-available rather than throwing when no source matches', async () => {
    const linuxOnly = { id: 'l', name: 'L', sources: [
      { platform: 'linux', runnerType: 'flatpak', installSource: 'org.x.Y' },
    ] } as never;
    const macDeps = { ...(deps as object), platform: 'darwin' } as never;
    const res = await createInstaller(macDeps).uninstall(linuxOnly);
    expect(res).toMatchObject({ ok: false });
    expect((res as { error?: string }).error).toMatch(/not available/i);
  });

  // `update` is the fifth verb — every runner implements it (flatpak/appimage/winget/brew all
  // have their own update tests) but until now nothing dispatched to it, so a stale install had
  // no path forward inside Loadkit at all. Same resolve-and-delegate shape as install/uninstall.
  it('updates through the runner for this platform', async () => {
    calls.length = 0;
    const res = await createInstaller(deps).update(winEntry);
    expect(res).toEqual({ ok: true });
    expect(calls[0][0]).toBe('winget');
  });

  it('update reports not-available rather than throwing when no source matches', async () => {
    const linuxOnly = { id: 'l', name: 'L', sources: [
      { platform: 'linux', runnerType: 'flatpak', installSource: 'org.x.Y' },
    ] } as never;
    const macDeps = { ...(deps as object), platform: 'darwin' } as never;
    const res = await createInstaller(macDeps).update(linuxOnly);
    expect(res).toMatchObject({ ok: false });
    expect((res as { error?: string }).error).toMatch(/not available/i);
  });

  it('update throws NotImplementedError for a runnerType the registry does not know', async () => {
    const bogus = { id: 'b', name: 'B', sources: [
      { platform: 'win32', runnerType: 'carrier-pigeon', installSource: 'x' },
    ] } as never;
    await expect(createInstaller(deps).update(bogus)).rejects.toThrow(NotImplementedError);
  });

  it('launch no-ops (does not throw, does not spawn) when no source matches this platform', () => {
    const spawned: Array<[string, string[]]> = [];
    const linuxOnly = { id: 'l', name: 'L', sources: [
      { platform: 'linux', runnerType: 'flatpak', installSource: 'org.x.Y' },
    ] } as never;
    const macDeps = { ...(deps as object), platform: 'darwin', spawn: (c: string, a: string[]) => { spawned.push([c, a]); return {}; } } as never;
    expect(() => createInstaller(macDeps).launch(linuxOnly)).not.toThrow();
    expect(spawned).toEqual([]);
  });
});
