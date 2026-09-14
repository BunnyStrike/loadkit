// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGameStorage, defaultGameFolder, inspectGameFolder, linuxGameVolumes, type StorageFs } from './index';
const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
function disk() {
  const dirs = new Map([['/', 1], ['/home', 1], ['/home/user', 1], ['/run/media/user', 1], ['/run/media/user/Card', 2]]);
  const fs: StorageFs = {
    stat: vi.fn(async p => { if (!dirs.has(p)) throw missing(); return { dev: dirs.get(p)!, isDirectory: () => true }; }),
    realpath: vi.fn(async p => p), writable: vi.fn(async () => {}), free: vi.fn(async () => 1000),
  };
  return { fs, dirs };
}
it('uses a dedicated home game folder on each OS', () => {
  expect(defaultGameFolder('/home/deck', 'linux')).toBe('/home/deck/Games/Loadkit');
  expect(defaultGameFolder('/Users/player', 'darwin')).toBe('/Users/player/Games/Loadkit');
  expect(defaultGameFolder('C:\\Users\\player', 'win32')).toBe('C:\\Users\\player\\Games\\Loadkit');
});
it('discovers actual mounted cards and decodes spaces, excluding system mounts', () => {
  expect(linuxGameVolumes('1 0 8:1 / / rw - ext4 /dev/a rw\n2 0 8:2 / /run/media/deck/My\\040Card rw - ext4 /dev/b rw\n3 0 8:3 / /media/player/SD rw - ext4 /dev/c rw')).toEqual(['/run/media/deck/My Card', '/media/player/SD']);
});
it('checks a not-yet-created folder using its existing parent without creating it', async () => {
  const { fs } = disk();
  expect(await inspectGameFolder('/home/user/Games/Loadkit', undefined, fs)).toMatchObject({ location: { status: 'available', freeBytes: 1000 }, identity: { anchor: '/home/user', device: 1 } });
});
it('refuses disconnected or replaced devices instead of falling back to a parent disk', async () => {
  const { fs, dirs } = disk();
  const path = '/run/media/user/Card/Games/Loadkit';
  const expected = (await inspectGameFolder(path, undefined, fs)).identity!;
  dirs.delete('/run/media/user/Card');
  expect((await inspectGameFolder(path, expected, fs)).location.status).toBe('missing');
  dirs.set('/run/media/user/Card', 3);
  expect((await inspectGameFolder(path, expected, fs)).location.status).toBe('changed');
});
it('rejects changed symlink targets on the same disk and read-only locations', async () => {
  const { fs, dirs } = disk();
  const path = '/home/user/Games/Loadkit';
  const expected = (await inspectGameFolder(path, undefined, fs)).identity!;
  dirs.set('/home/user/Games', 1);
  vi.mocked(fs.realpath).mockImplementation(async p => p === '/home/user/Games' ? '/home/user/Other' : p);
  expect((await inspectGameFolder(path, expected, fs)).location.status).toBe('changed');
  vi.mocked(fs.writable).mockRejectedValue(new Error('EACCES'));
  expect((await inspectGameFolder('/home/user/new', undefined, fs)).location.status).toBe('read-only');
});
it('remembers choices atomically, rejects low space and preserves missing choices after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-storage-test-'));
  try {
    const { fs, dirs } = disk();
    const preferencePath = join(dir, 'storage.json');
    const deps = { home: '/home/user', platform: 'linux' as const, preferencePath, fs, volumes: async () => ['/run/media/user/Card'], chooseDirectory: async () => null };
    const service = createGameStorage(deps);
    const first = await service.get();
    expect(first.remembered).toBe(false);
    await service.select(first.choices[1].id);
    expect(JSON.parse(await readFile(preferencePath, 'utf8')).device).toBe(2);
    await expect(service.validate(1001)).rejects.toThrow('Not enough');
    expect(await service.validate(1000)).toBe('/run/media/user/Card/Games/Loadkit');
    dirs.delete('/run/media/user/Card');
    const restarted = createGameStorage(deps);
    expect((await restarted.get()).selected.status).toBe('missing');
    await expect(restarted.validate(1)).rejects.toThrow('unavailable');
    await restarted.select('home');
    expect((await restarted.get()).selected.status).toBe('available');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
it('does not silently reset corrupt preferences and a new explicit choice repairs them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-storage-test-'));
  try {
    const preferencePath = join(dir, 'storage.json');
    await writeFile(preferencePath, '{}');
    const service = createGameStorage({ home: '/home/user', platform: 'linux', preferencePath, fs: disk().fs, volumes: async () => [], chooseDirectory: async () => '/home/user/New' });
    await expect(service.get()).rejects.toThrow('saved game folder');
    expect((await service.browse()).selected.path).toBe('/home/user/New');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
it('checks real filesystem permissions and free space without creating the game directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-storage-native-'));
  try {
    const result = await inspectGameFolder(join(dir, 'Future Games'));
    expect(result.location.status).toBe('available');
    expect(result.location.freeBytes).toBeGreaterThan(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
