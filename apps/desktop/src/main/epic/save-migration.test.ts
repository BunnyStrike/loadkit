// @vitest-environment node
import { mkdtemp, mkdir, readFile, readdir, realpath, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrateSaves, prefixUserDirs } from './save-migration';

const save = (prefix: string, user: string) => join(prefix, 'drive_c', 'users', user, 'AppData', 'Local', 'Remedy', 'AlanWake2');
async function prefixes() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lk-saves-')));
  const source = join(root, 'Prefixes', 'Alan Wake 2'), target = join(root, 'AlanWake2.loadkit-prefix');
  await mkdir(join(target, 'drive_c', 'users', 'steamuser'), { recursive: true });
  return { root, source, target, input: { templates: ['{AppData}/Remedy/AlanWake2'], sourcePrefix: source, targetPrefix: target,
    installDir: join(root, 'AlanWake2'), accountId: 'a'.repeat(32) } };
}

describe('migrateSaves', () => {
  it('copies the newest user save as primary and keeps the other beside it', async () => {
    const { source, target, input } = await prefixes();
    for (const user of ['deck', 'steamuser']) { await mkdir(save(source, user), { recursive: true }); await writeFile(join(save(source, user), 'slot1.sav'), user); }
    await utimes(join(save(source, 'deck'), 'slot1.sav'), new Date(2026, 9, 12), new Date(2026, 9, 12));
    await utimes(join(save(source, 'steamuser'), 'slot1.sav'), new Date(2026, 6, 1), new Date(2026, 6, 1));
    const result = await migrateSaves(input);
    expect(result.status).toBe('copied');
    expect(await readFile(join(save(target, 'steamuser'), 'slot1.sav'), 'utf8')).toBe('deck');
    expect(await readFile(join(`${save(target, 'steamuser')}.from-heroic-steamuser`, 'slot1.sav'), 'utf8')).toBe('steamuser');
  });
  it('reports nothing-found with the folders it checked', async () => {
    const { input } = await prefixes();
    const result = await migrateSaves(input);
    expect(result).toMatchObject({ status: 'nothing-found' });
  });
  it('never overwrites an existing destination file', async () => {
    const { source, target, input } = await prefixes();
    await mkdir(save(source, 'deck'), { recursive: true }); await writeFile(join(save(source, 'deck'), 'slot1.sav'), 'heroic');
    await mkdir(save(target, 'steamuser'), { recursive: true }); await writeFile(join(save(target, 'steamuser'), 'slot1.sav'), 'existing');
    expect((await migrateSaves(input)).status).toBe('collision');
    expect(await readFile(join(save(target, 'steamuser'), 'slot1.sav'), 'utf8')).toBe('existing');
  });
  it('leaves the Heroic prefix untouched', async () => {
    const { source, input } = await prefixes();
    await mkdir(save(source, 'deck'), { recursive: true }); await writeFile(join(save(source, 'deck'), 'slot1.sav'), 'x');
    await migrateSaves(input);
    expect(await readdir(save(source, 'deck'))).toEqual(['slot1.sav']);
  });
  it('skips symlinks and copies nested files', async () => {
    const { root, source, target, input } = await prefixes();
    const dir = save(source, 'deck');
    await mkdir(join(dir, 'sub'), { recursive: true });
    await writeFile(join(dir, 'sub', 'a.sav'), 'a');
    await writeFile(join(root, 'secret.txt'), 'secret');
    await symlink(join(root, 'secret.txt'), join(dir, 'link.sav'));
    await symlink(root, join(dir, 'linkdir'));
    const result = await migrateSaves(input);
    expect(result).toMatchObject({ status: 'copied', copied: [{ files: 1 }] });
    expect(await readdir(save(target, 'steamuser'))).toEqual(['sub']);
  });
  it('ignores a save folder reached through a symlink out of the prefix', async () => {
    const { root, source, input } = await prefixes();
    await mkdir(join(root, 'outside'), { recursive: true });
    await writeFile(join(root, 'outside', 'x.sav'), 'x');
    await mkdir(join(source, 'drive_c', 'users', 'deck', 'AppData', 'Local', 'Remedy'), { recursive: true });
    await symlink(join(root, 'outside'), save(source, 'deck'));
    expect((await migrateSaves(input)).status).toBe('nothing-found');
  });
  it('stops on collision midway and leaves earlier copies in place', async () => {
    const { source, target, input } = await prefixes();
    await mkdir(save(source, 'deck'), { recursive: true });
    await writeFile(join(save(source, 'deck'), 'a.sav'), 'new-a');
    await writeFile(join(save(source, 'deck'), 'b.sav'), 'new-b');
    await mkdir(save(target, 'steamuser'), { recursive: true });
    await writeFile(join(save(target, 'steamuser'), 'b.sav'), 'existing-b');
    const result = await migrateSaves(input);
    expect(result).toEqual({ status: 'collision', path: join(save(target, 'steamuser'), 'b.sav') });
    expect(await readFile(join(save(target, 'steamuser'), 'b.sav'), 'utf8')).toBe('existing-b');
  });
});

describe('prefixUserDirs', () => {
  it('lists users with steamuser first and drops Public', async () => {
    const { source } = await prefixes();
    for (const u of ['Public', 'zed', 'deck', 'steamuser']) await mkdir(join(source, 'drive_c', 'users', u), { recursive: true });
    expect((await prefixUserDirs(source)).map(p => p.split('/').pop())).toEqual(['steamuser', 'deck', 'zed']);
  });
  it('treats a missing prefix as no users', async () => {
    const { source } = await prefixes();
    expect(await prefixUserDirs(source)).toEqual([]);
  });
});
