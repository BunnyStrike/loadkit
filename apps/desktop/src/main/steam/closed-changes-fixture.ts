// Shared by the closed-changes tests: a fake Steam folder with two accounts, and a way to write the change file the helper reads.
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { ChangeFs, ClosedChangeContext, SteamChange } from './closed-changes';
import type { QueueContext } from './closed-changes-queue';
import type { RelaunchChild } from './relaunch';
import { buildTileShortcutEntry } from './shortcut';
import { addEntry, emptyShortcuts, serialize } from './vdf';

export const APP_IMAGE = '/home/deck/Loadkit.AppImage';
export const ID = '11111111-1111-4111-8111-111111111111';
export const tile = {
  ...buildTileShortcutEntry({ name: 'Poke 646', exe: APP_IMAGE, launchOptions: '--launch-mod=poke646', startDir: '/home/deck/' }),
  AllowDesktopConfig: false,
};
export const addTile: SteamChange = { kind: 'shortcut-add', entry: tile, artwork: {} };
export const protonTen: SteamChange = { kind: 'compat', appId: '70', tool: { name: 'proton_10' } };
export const existing = { AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: 'run x', appid: 7 };

const roots: string[] = [];
export async function cleanupFixtures() {
  // A spawned script can still be writing into the root when a test ends, which makes a single
  // rm fail with ENOTEMPTY under load. Let rm retry for that race.
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
export function track(dir: string) {
  roots.push(dir);
}

export async function fixture(options: { running?: () => Promise<boolean>; fs?: ChangeFs } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'closed-changes-')));
  roots.push(root);
  const steam = join(root, 'Steam');
  const config = await readFile(join(__dirname, '__fixtures__/config.vdf'), 'utf8');
  await mkdir(join(steam, 'config'), { recursive: true });
  await writeFile(join(steam, 'config/config.vdf'), config);
  const shortcutsOf = (user: string) => join(steam, 'userdata', user, 'config/shortcuts.vdf');
  for (const user of ['42', '77']) {
    await mkdir(join(steam, 'userdata', user, 'config'), { recursive: true });
    await writeFile(shortcutsOf(user), serialize(addEntry(emptyShortcuts(), existing)));
  }
  await mkdir(join(steam, 'userdata', '0'), { recursive: true });
  const ctx: ClosedChangeContext = {
    userData: join(root, 'userData'), steamRoot: steam, appImage: APP_IMAGE, running: options.running ?? (async () => false), fs: options.fs, newId: () => ID,
  };
  return {
    root, steam, config, ctx, shortcutsOf,
    changeFile: join(ctx.userData, 'steam-changes', `${ID}.json`),
    backupDir: join(ctx.userData, 'steam-changes', `${ID}.backup`),
    resultFile: join(ctx.userData, 'steam-changes', `${ID}.result.json`),
    originals: async () => ({
      config: await readFile(join(steam, 'config/config.vdf')), s42: await readFile(shortcutsOf('42')), s77: await readFile(shortcutsOf('77')),
    }),
    /** The change file the helper reads, written as queueSteamChanges would. */
    async writeChangeFile(changes: SteamChange[], over: Record<string, unknown> = {}) {
      await mkdir(join(ctx.userData, 'steam-changes'), { recursive: true });
      await writeFile(join(ctx.userData, 'steam-changes', `${ID}.json`), JSON.stringify({ version: 1, id: ID, steamRoot: steam, changes, ...over }));
      return join(ctx.userData, 'steam-changes', `${ID}.json`);
    },
  };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;

export type Call = { file: string; args: string[] };
export function queueContext(base: ClosedChangeContext, overrides: Partial<QueueContext> = {}, outcome: (c: Call) => 'ok' | 'error' | 'exit1' = () => 'ok') {
  const calls: Call[] = [];
  const spawn = vi.fn((file: string, args: string[]): RelaunchChild => {
    calls.push({ file, args });
    const how = outcome({ file, args });
    return {
      unref() {},
      on(event, cb) {
        if (event === 'error' && how === 'error') queueMicrotask(() => cb(new Error('spawn ENOENT')));
        if (event === 'exit' && how !== 'error') queueMicrotask(() => cb(how === 'ok' ? 0 : 1));
        return this;
      },
    };
  });
  const ctx: QueueContext = {
    ...base, platform: 'linux', appImage: APP_IMAGE, steamAppId: '3219050300', pid: 4242, env: { PATH: '/usr/bin', HOME: '/home/deck' },
    allowRestart: true, findSteam: () => '/usr/bin/steam', spawn, sleep: () => new Promise<void>(() => undefined), now: () => 1700000000000, ...overrides,
  };
  return { ctx, calls, spawn };
}
export const steamChangesFiles = async (ctx: ClosedChangeContext) => (await readdir(join(ctx.userData, 'steam-changes')).catch(() => [])).sort();
