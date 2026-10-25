// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configNode, selectedProton, strictSteamConfig } from './steam-config';
import {
  configureSteamProton,
  inspectSteamSetup,
  restoreSteamProton,
  restoreNeedsSteamChange,
  steamClientRunning,
  withoutProtonSelection,
  withProtonSelection,
} from './steam-setup';
import { inspectModInstallation } from './installation';
import type { QueueResult, SteamChange } from '../steam/closed-changes';
import { queueSteamChanges } from '../steam/closed-changes-queue';

const binding = { name: 'proton_11', appId: '4628710' };
// Shaped like a real SteamOS config.vdf: tabs, other games' mappings, sections around it.
const CONFIG = `"InstallConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"AutoUpdateWindowEnabled"\t\t"0"
\t\t\t\t"CompatToolMapping"
\t\t\t\t{
\t\t\t\t\t"2215430"
\t\t\t\t\t{
\t\t\t\t\t\t"name"\t\t"proton_experimental"
\t\t\t\t\t\t"config"\t\t""
\t\t\t\t\t\t"priority"\t\t"250"
\t\t\t\t\t}
\t\t\t\t\t"620"
\t\t\t\t\t{
\t\t\t\t\t\t"name"\t\t"steamlinuxruntime"
\t\t\t\t\t\t"config"\t\t""
\t\t\t\t\t\t"priority"\t\t"250"
\t\t\t\t\t}
\t\t\t\t}
\t\t\t\t"ConnectCache"\t\t"keep-me"
\t\t\t}
\t\t}
\t}
}
`;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('adds only Half-Life’s selection and keeps every other setting', () => {
  const next = withProtonSelection(CONFIG, binding);
  expect(selectedProton(next)).toBe('proton_11');
  let steam = strictSteamConfig(next);
  for (const key of ['installconfigstore', 'software', 'valve', 'steam']) steam = configNode(steam[key]);
  expect(steam.connectcache).toBe('keep-me');
  expect(configNode(configNode(steam.compattoolmapping)['2215430']).name).toBe('proton_experimental');
  expect(next.startsWith(CONFIG.slice(0, CONFIG.indexOf('"CompatToolMapping"')))).toBe(true);
  expect(withoutProtonSelection(next, binding)).toBe(CONFIG);
});

it('creates the mapping section when Steam has none yet', () => {
  const bare = '"InstallConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"a"\t\t"b"\n\t\t\t}\n\t\t}\n\t}\n}\n';
  const next = withProtonSelection(bare, binding);
  expect(selectedProton(next)).toBe('proton_11');
  expect(withoutProtonSelection(next, binding)).not.toContain('"70"');
});

it('never overrides a selection the user already made', () => {
  const chosen = withProtonSelection(CONFIG, { name: 'proton_9', appId: '2805730' });
  expect(() => withProtonSelection(chosen, binding)).toThrow(/already/);
  expect(() => withoutProtonSelection(chosen, binding)).toThrow(/changed/);
});

it('refuses ambiguous or damaged configuration', () => {
  const odd = CONFIG.replace('"620"', '"70"').replace('"steamlinuxruntime"', '"bad name!"');
  expect(() => withProtonSelection(odd, binding)).toThrow(/already/);
  expect(() => withProtonSelection(CONFIG.slice(0, -4), binding)).toThrow();
  expect(() => withProtonSelection(CONFIG, { name: 'x" "y', appId: '1' })).toThrow();
});

async function steamFixture(options: { launchOptions?: string; hlExe?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-setup-')));
  roots.push(root);
  const put = async (path: string, value: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  };
  const steam = join(root, 'Steam');
  const game = join(steam, 'steamapps/common/Half-Life');
  await put(join(steam, 'config/config.vdf'), CONFIG);
  await put(join(steam, 'steamapps/appmanifest_70.acf'), '"AppState" { "appid" "70" "installdir" "Half-Life" "buildid" "1" }');
  await mkdir(game, { recursive: true });
  if (options.hlExe) await put(join(game, 'hl.exe'), 'MZ');
  await put(
    join(steam, 'userdata/42/config/localconfig.vdf'),
    `"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "70" { "LaunchOptions" "${options.launchOptions ?? ''}" } } } } } }`,
  );
  const install = await inspectModInstallation({ store: 'steam', appId: '70', name: 'Half-Life', installDir: game, libraryPath: steam });
  // The real flow with Steam closed: changes land in the fixture's files, with backups under userData.
  const queue = (changes: SteamChange[]) =>
    queueSteamChanges(changes, {
      userData: join(root, 'userData'), steamRoot: steam, running: async () => false, platform: 'linux', appImage: undefined, steamAppId: undefined, pid: 1, env: {}, allowRestart: false,
    });
  return { root, steam, install, queue, context: { steamRoot: steam, previousFile: join(root, 'userData/loadkit/mods/steam-compat-previous.json'), queue } };
}

it('reports each outstanding step and offers to configure whether or not Steam is running', async () => {
  const f = await steamFixture({ launchOptions: '-dev' });
  const running = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => true });
  expect(running.steps.map((s) => [s.id, s.done])).toEqual([['proton', false], ['windows-files', false], ['launch-options', false]]);
  expect(running).toMatchObject({ canConfigure: true, steamRunning: true });
  expect(running.steps[0].label).toContain('Proton 11.0');
  const closed = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => false });
  expect(closed).toMatchObject({ canConfigure: true, steamRunning: false });
});

it('does not offer to set Steam up when it is running and a restart cannot work, and says why', async () => {
  const f = await steamFixture();
  const blocked = { ...f.context, restartBlocked: 'Loadkit is running from a file named with its version.' };
  const running = await inspectSteamSetup(f.install, binding, { ...blocked, running: async () => true });
  expect(running).toMatchObject({ canConfigure: false, steamRunning: true, note: blocked.restartBlocked });
  // Steam closed: no restart is needed, so the restriction does not apply.
  expect(await inspectSteamSetup(f.install, binding, { ...blocked, running: async () => false })).toMatchObject({ canConfigure: true });
});

it('configures Steam with a backup, then puts the earlier setting back exactly', async () => {
  const f = await steamFixture({ hlExe: true });
  const context = { ...f.context, running: async () => false };
  expect(await configureSteamProton(binding, context)).toEqual({ restarting: false });
  const config = join(f.steam, 'config/config.vdf');
  expect(selectedProton(await readFile(config, 'utf8'))).toBe('proton_11');
  const backups = await readdir(join(f.root, 'userData/steam-changes'));
  const saved = join(f.root, 'userData/steam-changes', backups.find((n) => n.endsWith('.backup'))!, 'config.vdf');
  expect(await readFile(saved, 'utf8')).toBe(CONFIG);
  const after = await inspectSteamSetup(f.install, binding, context);
  expect(after.steps.every((s) => s.done)).toBe(true);
  expect(after.canConfigure).toBe(false);
  // Nothing recorded as "before" but none: removing the last mod puts back no tool at all.
  expect(JSON.parse(await readFile(context.previousFile, 'utf8'))).toEqual({ version: 1, previous: null, set: 'proton_11' });
  expect(await restoreSteamProton(context)).toEqual({ restarting: false });
  expect(await readFile(config, 'utf8')).toBe(CONFIG);
  await expect(readFile(context.previousFile, 'utf8')).rejects.toThrow();
  expect((await readdir(dirname(config))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

it('queues the change for a restart of Steam when it is running, keeping the file for the helper to change', async () => {
  const f = await steamFixture();
  const queue = vi.fn(async (): Promise<QueueResult> => ({ ok: true, restarting: true }));
  expect(await configureSteamProton(binding, { ...f.context, queue })).toEqual({ restarting: true });
  expect(queue).toHaveBeenCalledWith([{ kind: 'compat', appId: '70', tool: { name: 'proton_11' } }]);
  expect(await readFile(join(f.steam, 'config/config.vdf'), 'utf8')).toBe(CONFIG);
});

it('hands back "needs a restart" without noting or queuing anything when the person has not agreed', async () => {
  const f = await steamFixture();
  const queue = vi.fn(async (): Promise<QueueResult> => ({ ok: false, needsRestart: true, reason: 'Steam will restart for a few seconds to finish this.' }));
  expect(await configureSteamProton(binding, { ...f.context, queue })).toEqual({ restarting: false, needsRestart: true });
  await expect(readFile(f.context.previousFile, 'utf8')).rejects.toThrow(); // nothing was recorded for a change that did not happen
});

it('forgets the note and reports why when the change cannot be queued', async () => {
  const f = await steamFixture();
  const queue = async (): Promise<QueueResult> => ({ ok: false, reason: 'Loadkit could not find the steam command.' });
  await expect(configureSteamProton(binding, { ...f.context, queue })).rejects.toThrow('steam command');
  await expect(readFile(f.context.previousFile, 'utf8')).rejects.toThrow();
});

it('never overwrites a selection that is already there, or changes anything when the edit is impossible', async () => {
  const f = await steamFixture();
  await writeFile(join(f.steam, 'config/config.vdf'), withProtonSelection(CONFIG, { name: 'proton_9', appId: '2805730' }));
  const queue = vi.fn(f.queue);
  await expect(configureSteamProton(binding, { ...f.context, queue })).rejects.toThrow(/already/);
  expect(queue).not.toHaveBeenCalled();
  await expect(readFile(f.context.previousFile, 'utf8')).rejects.toThrow();
});

it('puts back the tool Steam had before Loadkit set one, and leaves a choice the person made since', async () => {
  const f = await steamFixture();
  const config = join(f.steam, 'config/config.vdf');
  await mkdir(dirname(f.context.previousFile), { recursive: true });
  const record = { version: 1, previous: { name: 'proton_9' }, set: 'proton_11' };
  await writeFile(f.context.previousFile, JSON.stringify(record));
  await writeFile(config, withProtonSelection(CONFIG, binding));
  const queue = vi.fn(f.queue);
  await restoreSteamProton({ ...f.context, queue });
  expect(queue).toHaveBeenCalledWith([{ kind: 'compat', appId: '70', tool: { name: 'proton_9' } }]);
  expect(selectedProton(await readFile(config, 'utf8'))).toBe('proton_9');
  // Now the person's own choice stands: nothing is queued, the stale note is dropped.
  await writeFile(f.context.previousFile, JSON.stringify(record));
  queue.mockClear();
  expect(await restoreSteamProton({ ...f.context, queue })).toEqual({ restarting: false });
  expect(queue).not.toHaveBeenCalled();
  expect(selectedProton(await readFile(config, 'utf8'))).toBe('proton_9');
  await expect(readFile(f.context.previousFile, 'utf8')).rejects.toThrow();
});

it('keeps the earlier-tool note when a restart is needed to restore it', async () => {
  const f = await steamFixture();
  await configureSteamProton(binding, f.context);
  const queue = async (): Promise<QueueResult> => ({ ok: true, restarting: true });
  expect(await restoreSteamProton({ ...f.context, queue })).toEqual({ restarting: true });
  expect(JSON.parse(await readFile(f.context.previousFile, 'utf8')).set).toBe('proton_11');
});

it('detects the Steam client by process name', async () => {
  const proc = await realpath(await mkdtemp(join(tmpdir(), 'mod-proc-')));
  roots.push(proc);
  await mkdir(join(proc, '12'));
  await writeFile(join(proc, '12/comm'), 'bash\n');
  await mkdir(join(proc, 'self'));
  expect(await steamClientRunning(proc)).toBe(false);
  await mkdir(join(proc, '99'));
  await writeFile(join(proc, '99/comm'), 'steam\n');
  expect(await steamClientRunning(proc)).toBe(true);
});

it('refuses to rewrite a settings file that is not plain UTF-8 or uses CRLF', async () => {
  const f = await steamFixture();
  const config = join(f.steam, 'config/config.vdf');
  const latin1 = Buffer.concat([Buffer.from(CONFIG.replace('keep-me', 'caf')), Buffer.from([0xe9])]);
  await writeFile(config, latin1);
  const context = { ...f.context, running: async () => false };
  await expect(configureSteamProton(binding, context)).rejects.toThrow(/unexpected characters/);
  expect(await readFile(config)).toEqual(latin1);
  const status = await inspectSteamSetup(f.install, binding, context);
  expect(status).toMatchObject({ canConfigure: false, note: expect.stringMatching(/unexpected characters/) });
  expect(() => withProtonSelection(CONFIG.replace(/\n/g, '\r\n'), binding)).toThrow(/unexpected format/);
});

it('does not offer the change when an unusable Half-Life entry already exists', async () => {
  const f = await steamFixture();
  await writeFile(join(f.steam, 'config/config.vdf'), CONFIG.replace('"620"', '"70"').replace('"steamlinuxruntime"', '""'));
  const status = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => false });
  expect(status.canConfigure).toBe(false);
  expect(status.note).toMatch(/already/);
});

it('says when launch options could not be read instead of claiming they are set', async () => {
  const f = await steamFixture();
  await writeFile(join(f.steam, 'userdata/42/config/localconfig.vdf'), '"UserLocalConfigStore" { "bad\\n" "x" }');
  const status = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => true });
  expect(status.steps[2]).toMatchObject({ done: false, label: expect.stringMatching(/could not read/) });
});

it('refuses Flatpak Steam roots', async () => {
  await expect(configureSteamProton(binding, { steamRoot: '/home/u/.var/app/com.valvesoftware.Steam/data/Steam', previousFile: '/tmp/x', queue: async () => ({ ok: true, restarting: false }), running: async () => false }))
    .rejects.toThrow(/Flatpak/);
});

it('knows whether putting the setting back would be a change at all', async () => {
  const f = await steamFixture();
  expect(await restoreNeedsSteamChange(f.context)).toBe(false); // nothing recorded
  await configureSteamProton(binding, f.context);
  expect(await restoreNeedsSteamChange(f.context)).toBe(true);
  await writeFile(join(f.steam, 'config/config.vdf'), withoutProtonSelection(await readFile(join(f.steam, 'config/config.vdf'), 'utf8'), binding));
  expect(await restoreNeedsSteamChange(f.context)).toBe(false); // the person already changed it
});

it('hands back "needs a restart" from restore too, keeping the note', async () => {
  const f = await steamFixture();
  await configureSteamProton(binding, f.context);
  const queue = async (): Promise<QueueResult> => ({ ok: false, needsRestart: true, reason: 'x' });
  expect(await restoreSteamProton({ ...f.context, queue })).toEqual({ restarting: false, needsRestart: true });
  expect(JSON.parse(await readFile(f.context.previousFile, 'utf8')).set).toBe('proton_11');
});

const removeTile: SteamChange = { kind: 'shortcut-remove', appName: 'They Hunger', launchOptions: '--play-mod=they-hunger' };
it('puts a removed mod’s tile in the same batch as the compatibility restore: one queue call, one restart', async () => {
  const f = await steamFixture();
  await configureSteamProton(binding, f.context);
  const queue = vi.fn(async (): Promise<QueueResult> => ({ ok: true, restarting: true }));
  expect(await restoreSteamProton({ ...f.context, queue }, [removeTile])).toEqual({ restarting: true });
  expect(queue).toHaveBeenCalledOnce();
  expect(queue).toHaveBeenCalledWith([{ kind: 'compat', appId: '70', tool: null }, removeTile]);
  expect(JSON.parse(await readFile(f.context.previousFile, 'utf8')).set).toBe('proton_11'); // kept until the restart is over
});
it('still removes the tile when there is no compatibility setting to put back, and leaves the note alone', async () => {
  const f = await steamFixture();
  const queue = vi.fn(async (): Promise<QueueResult> => ({ ok: true, restarting: false }));
  expect(await restoreSteamProton({ ...f.context, queue }, [removeTile])).toEqual({ restarting: false });
  expect(queue).toHaveBeenCalledWith([removeTile]);
  // The person changed Half-Life's tool themselves: their choice stands, but the tile still goes.
  await configureSteamProton(binding, f.context);
  await writeFile(join(f.steam, 'config/config.vdf'), withoutProtonSelection(await readFile(join(f.steam, 'config/config.vdf'), 'utf8'), binding));
  queue.mockClear();
  expect(await restoreSteamProton({ ...f.context, queue }, [removeTile])).toEqual({ restarting: false });
  expect(queue).toHaveBeenCalledWith([removeTile]);
  await expect(readFile(f.context.previousFile, 'utf8')).rejects.toThrow();
});
it('does nothing at all when there is neither a setting to restore nor a tile to remove', async () => {
  const f = await steamFixture();
  const queue = vi.fn(async (): Promise<QueueResult> => ({ ok: true, restarting: false }));
  expect(await restoreSteamProton({ ...f.context, queue }, [])).toEqual({ restarting: false });
  expect(queue).not.toHaveBeenCalled();
});
it('asks for agreement once for the whole batch', async () => {
  const f = await steamFixture();
  await configureSteamProton(binding, f.context);
  const queue = async (): Promise<QueueResult> => ({ ok: false, needsRestart: true, reason: 'x' });
  expect(await restoreSteamProton({ ...f.context, queue }, [removeTile])).toEqual({ restarting: false, needsRestart: true });
  expect(JSON.parse(await readFile(f.context.previousFile, 'utf8')).set).toBe('proton_11');
});
