// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configNode, selectedProton, strictSteamConfig } from './steam-config';
import {
  configureSteamProton,
  inspectSteamSetup,
  steamClientRunning,
  unconfigureSteamProton,
  withoutProtonSelection,
  withProtonSelection,
} from './steam-setup';
import { inspectModInstallation } from './installation';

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
  return { root, steam, install, context: { steamRoot: steam, backupDir: join(root, 'backups') } };
}

it('reports each outstanding step and offers to configure only while Steam is closed', async () => {
  const f = await steamFixture({ launchOptions: '-dev' });
  const running = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => true });
  expect(running.steps.map((s) => [s.id, s.done])).toEqual([['proton', false], ['windows-files', false], ['launch-options', false]]);
  expect(running).toMatchObject({ canConfigure: false, steamRunning: true });
  expect(running.steps[0].label).toContain('Proton 11.0');
  const closed = await inspectSteamSetup(f.install, binding, { ...f.context, running: async () => false });
  expect(closed.canConfigure).toBe(true);
});

it('configures Steam with a backup, then undoes it exactly', async () => {
  const f = await steamFixture({ hlExe: true });
  const context = { ...f.context, running: async () => false };
  await configureSteamProton(binding, context);
  const config = join(f.steam, 'config/config.vdf');
  expect(selectedProton(await readFile(config, 'utf8'))).toBe('proton_11');
  const backups = await readdir(f.context.backupDir);
  expect(backups).toHaveLength(1);
  expect(await readFile(join(f.context.backupDir, backups[0]), 'utf8')).toBe(CONFIG);
  const after = await inspectSteamSetup(f.install, binding, context);
  expect(after.steps.every((s) => s.done)).toBe(true);
  expect(after.canConfigure).toBe(false);
  await unconfigureSteamProton(binding, context);
  expect(await readFile(config, 'utf8')).toBe(CONFIG);
  expect((await readdir(dirname(config))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

it('refuses to write while Steam is running', async () => {
  const f = await steamFixture();
  await expect(configureSteamProton(binding, { ...f.context, running: async () => true })).rejects.toThrow(/Close Steam/);
  expect(await readFile(join(f.steam, 'config/config.vdf'), 'utf8')).toBe(CONFIG);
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
  await expect(configureSteamProton(binding, { steamRoot: '/home/u/.var/app/com.valvesoftware.Steam/data/Steam', backupDir: '/tmp/x', running: async () => false }))
    .rejects.toThrow(/Flatpak/);
});
