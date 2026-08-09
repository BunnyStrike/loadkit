import { describe, it, expect, vi } from 'vitest';
import { assertFlatpakId, isFlatpakInstalled, installFlatpak, uninstallFlatpak, runFlatpak, flatpakRunner } from './flatpak';
import type { StreamProc } from './types';

function fakeStream(chunks: string[], code: number): StreamProc {
  return {
    onStdout(cb) { chunks.forEach((c) => cb(c)); },
    onClose(cb) { cb(code); },
  };
}

describe('flatpak', () => {
  it('isFlatpakInstalled true when `flatpak info` exits 0', () => {
    const run = vi.fn((_c: string, a: string[]) => ({ status: a[0] === 'info' ? 0 : 1 }));
    expect(isFlatpakInstalled('com.x.Y', run)).toBe(true);
    expect(run).toHaveBeenCalledWith('flatpak', ['info', '--', 'com.x.Y']);
  });
  it('installFlatpak runs --user install, streams parsed progress, resolves ok', async () => {
    const seen: (number | null)[] = [];
    const spawnStream = vi.fn(() => fakeStream(['Installing 30%', 'no-pct-line', 'Installing 90%'], 0));
    const res = await installFlatpak('com.x.Y', spawnStream, (p) => seen.push(p.percent));
    expect(spawnStream).toHaveBeenCalledWith('flatpak', ['install', '--user', '-y', 'flathub', '--', 'com.x.Y']);
    expect(res.ok).toBe(true);
    expect(seen).toEqual([30, 90]); // only lines with a percent emit
  });
  it('installFlatpak resolves ok:false on nonzero exit', async () => {
    const spawnStream = () => fakeStream([], 1);
    const res = await installFlatpak('com.x.Y', spawnStream, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
  });
  it('uninstallFlatpak runs --user uninstall', () => {
    const run = vi.fn(() => ({ status: 0 }));
    expect(uninstallFlatpak('com.x.Y', run).ok).toBe(true);
    expect(run).toHaveBeenCalledWith('flatpak', ['uninstall', '--user', '-y', '--', 'com.x.Y']);
  });
  it('runFlatpak spawns `flatpak run` detached with an error handler', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    runFlatpak('com.x.Y', spawn);
    expect(spawn).toHaveBeenCalledWith('flatpak', ['run', '--', 'com.x.Y'], { detached: true, stdio: 'ignore' });
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(child.unref).toHaveBeenCalled();
  });

  describe('assertFlatpakId (argument injection guard)', () => {
    it('accepts a normal reverse-DNS id', () => {
      expect(() => assertFlatpakId('com.discordapp.Discord')).not.toThrow();
    });
    it.each(['-evil', '--foo', 'a b', ''])('rejects %j', (bad) => {
      expect(() => assertFlatpakId(bad)).toThrow(/invalid flatpak id/);
    });
  });

  describe('flatpakRunner.update', () => {
    // flatpak only ever needs `installSource` (the id); `name` is required by RunnerTarget
    // but flatpakRunner ignores it.
    it('updates the user installation, with the -- separator', async () => {
      const calls: Array<[string, string[]]> = [];
      const run = (cmd: string, args: string[]) => { calls.push([cmd, args]); return { status: 0 }; };
      const target = { installSource: 'org.prismlauncher.PrismLauncher', name: 'Prism Launcher' };
      await expect(flatpakRunner.update(target, { run } as never)).resolves.toEqual({ ok: true });
      // --user matches install/uninstall: a system-scope update would need root and fail.
      // `--` stops a hostile id being read as a flag, same as every other flatpak call here.
      expect(calls[0]).toEqual(['flatpak', ['update', '--user', '-y', '--', 'org.prismlauncher.PrismLauncher']]);
    });

    it('rejects an id that could be smuggled in as a flag', () => {
      const run = () => ({ status: 0 });
      const target = { installSource: '--nefarious', name: 'x' };
      expect(() => flatpakRunner.update(target, { run } as never)).toThrow(/invalid flatpak id/);
    });

    it('reports the exit code when the update fails', async () => {
      const run = () => ({ status: 1 });
      const target = { installSource: 'org.x.Y', name: 'x' };
      await expect(flatpakRunner.update(target, { run } as never)).resolves.toEqual({
        ok: false,
        error: 'flatpak update exited 1',
      });
    });
  });

  describe('every flatpak function rejects a malicious id', () => {
    it('isFlatpakInstalled throws before calling run', () => {
      const run = vi.fn();
      expect(() => isFlatpakInstalled('-evil', run)).toThrow(/invalid flatpak id/);
      expect(run).not.toHaveBeenCalled();
    });
    it('installFlatpak throws before spawning', async () => {
      const spawnStream = vi.fn();
      expect(() => installFlatpak('--foo', spawnStream, () => {})).toThrow(/invalid flatpak id/);
      expect(spawnStream).not.toHaveBeenCalled();
    });
    it('uninstallFlatpak throws before calling run', () => {
      const run = vi.fn();
      expect(() => uninstallFlatpak('a b', run)).toThrow(/invalid flatpak id/);
      expect(run).not.toHaveBeenCalled();
    });
    it('runFlatpak throws before spawning', () => {
      const spawn = vi.fn();
      expect(() => runFlatpak('', spawn)).toThrow(/invalid flatpak id/);
      expect(spawn).not.toHaveBeenCalled();
    });
  });
});
