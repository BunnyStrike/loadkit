import { describe, it, expect, vi } from 'vitest';
import { createInstaller } from './index';
import { NotImplementedError } from './types';

const flatpakEntry = { id: 'discord', name: 'Discord', url: '', coverUrl: 'c', category: 'Apps', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' } as const;
const webEntry = { id: 'netflix', name: 'Netflix', url: 'https://x', coverUrl: 'c', category: 'E' } as const;

function fakeStream(code: number) { return { onStdout(cb: (c: string) => void) { cb('Installing 50%'); }, onClose(cb: (n: number | null) => void) { cb(code); } }; }
function deps(over = {}) {
  return {
    platform: 'linux' as NodeJS.Platform, home: '/home/deck',
    run: vi.fn((_c: string, a: string[]) => ({ status: a[0] === 'info' ? 0 : 0 })),
    spawnStream: vi.fn(() => fakeStream(0)),
    spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
    appImage: {
      fetch: vi.fn(),
      ensureDir: vi.fn(),
      writeChunk: vi.fn(),
      chmod: vi.fn(),
      remove: vi.fn(),
      exists: vi.fn(() => false),
      createHash: vi.fn(() => ({ update: vi.fn(), digest: vi.fn(() => '') })),
    },
    emit: vi.fn(),
    ...over,
  };
}

describe('installer', () => {
  it('isInstalled(flatpak) uses flatpak info', () => {
    const d = deps();
    expect(createInstaller(d).isInstalled(flatpakEntry as any)).toBe(true);
    expect(d.run).toHaveBeenCalledWith('flatpak', ['info', '--', 'com.discordapp.Discord']);
  });
  it('install(flatpak) runs install, emits progress with the entry id, returns ok', async () => {
    const d = deps();
    const res = await createInstaller(d).install(flatpakEntry as any);
    expect(res.ok).toBe(true);
    expect(d.emit).toHaveBeenCalledWith(expect.objectContaining({ id: 'discord', percent: 50 }));
  });
  it('install(web) throws not-installable', async () => {
    await expect(createInstaller(deps()).install(webEntry as any)).rejects.toThrow(/not installable/i);
  });
  it('install throws NotImplementedError on non-linux', async () => {
    await expect(createInstaller(deps({ platform: 'darwin' })).install(flatpakEntry as any)).rejects.toThrow(NotImplementedError);
  });
});
