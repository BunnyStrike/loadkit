// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inspectModInstallation } from './installation';
import { observeSteamProton } from './steam-proton';
const HUNGER_ARGS = ['-game', 'Hunger'];
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function steamFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-proton-')));
  roots.push(root);
  const steam = join(root, 'Steam'),
    library = join(root, 'External Library'),
    tool = join(library, 'steamapps/common/Proton Fixture');
  const game = join(library, 'steamapps/common/Half Life');
  const put = async (path: string, value: string | Buffer) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  };
  const selection =
    '"InstallConfigStore" { "Software" { "Valve" { "Steam" { "CompatToolMapping" { "70" { "name" "proton_fixture" } } } } } }';
  const configPath = join(steam, 'config/config.vdf');
  await put(configPath, selection);
  await put(
    join(steam, 'steamapps/libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" "${steam}" } "1" { "path" "${library}" } }`,
  );
  await put(
    join(library, 'steamapps/appmanifest_70.acf'),
    '"AppState" { "appid" "70" "installdir" "Half Life" "StateFlags" "4" "buildid" "123" "InstalledDepots" { "71" { "manifest" "123456" } } }',
  );
  await put(
    join(library, 'steamapps/appmanifest_999.acf'),
    '"AppState" { "appid" "999" "installdir" "Proton Fixture" "StateFlags" "4" "buildid" "456" }',
  );
  await put(
    join(tool, 'toolmanifest.vdf'),
    '"manifest" { "compatmanager_layer_name" "proton" "commandline" "/proton %verb%" }',
  );
  await put(join(tool, 'version'), 'fixture-proton-1\n');
  await put(join(tool, 'proton'), 'synthetic launcher');
  const engine = Buffer.alloc(128);
  engine.write('MZ');
  engine.writeUInt32LE(64, 0x3c);
  engine.write('PE\0\0', 64);
  engine.writeUInt16LE(0x14c, 68);
  await put(join(game, 'hl.exe'), engine);
  const userPath = join(steam, 'userdata/123/config/localconfig.vdf');
  await put(
    userPath,
    '"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "70" { "LaunchOptions" "" } } } } } }',
  );
  await put(join(steam, 'package/steam_client_ubuntu12.installed'), 'fixture-client-build');
  const launcherPath = join(root, 'bin/steam');
  await put(launcherPath, 'fixture-steam-wrapper');
  const install = await inspectModInstallation({
    store: 'steam',
    appId: '70',
    name: 'Half-Life',
    installDir: game,
    libraryPath: library,
  });
  return {
    root,
    steam,
    library,
    tool,
    game,
    engine,
    put,
    configPath,
    userPath,
    install,
    context: { steamRoot: steam, nativeSteamRoot: steam, launcherPath, systemCompatDirs: [join(root, 'system-tools')] },
    bindings: [{ name: 'proton_fixture', appId: '999' }],
  };
}
it('observes an explicitly selected Proton in an external library without editing Steam or creating a prefix', async () => {
  const f = await steamFixture(),
    before = await readFile(f.configPath);
  const observed = await observeSteamProton(f.install, f.context, f.bindings);
  expect(observed).toMatchObject({
    selection: 'proton_fixture',
    toolAppId: '999',
    toolRoot: f.tool,
    toolBuildId: '456',
    toolVersion: 'fixture-proton-1',
    prefix: join(f.library, 'steamapps/compatdata/70/pfx'),
  });
  expect(await readFile(f.configPath)).toEqual(before);
  await expect(realpath(observed.prefix)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each([
  'unmapped',
  'duplicate-tool',
  'duplicate-game',
  'custom-tool',
  'options',
  'truncated',
  'native-content',
  'linked-tool',
  'changed-root',
])('refuses %s ambiguity', async (mode) => {
  const f = await steamFixture();
  let bindings = f.bindings;
  if (mode === 'unmapped') bindings = [];
  if (mode === 'duplicate-tool' || mode === 'duplicate-game') {
    const app = mode === 'duplicate-tool' ? '999' : '70';
    await f.put(
      join(f.steam, `steamapps/appmanifest_${app}.acf`),
      await readFile(join(f.library, `steamapps/appmanifest_${app}.acf`)),
    );
    await mkdir(join(f.steam, 'steamapps/common', app === '999' ? 'Proton Fixture' : 'Half Life'), {
      recursive: true,
    });
  }
  if (mode === 'custom-tool')
    await f.put(
      join(f.steam, 'compatibilitytools.d/custom/compatibilitytool.vdf'),
      '"compatibilitytools" { "compat_tools" { "proton_fixture" { "display_name" "Shadow" } } }',
    );
  if (mode === 'options')
    await f.put(
      f.userPath,
      (await readFile(f.userPath, 'utf8')).replace('"LaunchOptions" ""', '"LaunchOptions" "-game other"'),
    );
  if (mode === 'truncated') await f.put(f.configPath, (await readFile(f.configPath, 'utf8')).slice(0, -1));
  if (mode === 'native-content')
    await f.put(
      join(f.tool, 'toolmanifest.vdf'),
      '"manifest" { "compatmanager_layer_name" "steamlinuxruntime" }',
    );
  if (mode === 'linked-tool') {
    const p = join(f.tool, 'proton');
    await rm(p);
    await symlink(f.context.launcherPath, p);
  }
  if (mode === 'changed-root') f.context.nativeSteamRoot = f.library;
  await expect(observeSteamProton(f.install, f.context, bindings)).rejects.toThrow();
});

// The declaration found on James's Steam Machine (a pass-through scout runtime no game uses).
const LEGACY_RUNTIME = `"compatibilitytools"
{
  "compat_tools"
  {
    "scout_ldlp"
    {
      "display_name" "Legacy runtime 1.0"
      "install_path" "."
      "from_oslist"  "linux"
      "to_oslist"    "linux"
      "aliases"      "scout_legacy"
    }
  }
}`;
it('allows custom tools that do not claim the selected Proton', async () => {
  const f = await steamFixture();
  await f.put(join(f.steam, 'compatibilitytools.d/LegacyRuntime/compatibilitytool.vdf'), LEGACY_RUNTIME);
  await mkdir(join(f.steam, 'compatibilitytools.d/empty-folder'), { recursive: true });
  await f.put(join(f.steam, 'compatibilitytools.d/stray-file.txt'), 'not a tool');
  await expect(observeSteamProton(f.install, f.context, f.bindings)).resolves.toMatchObject({ selection: 'proton_fixture' });
});
it.each([
  ['an alias', 'compatibilitytools.d/alias/compatibilitytool.vdf', '"compatibilitytools" { "compat_tools" { "other" { "aliases" "x PROTON_FIXTURE" } } }'],
  ['a malformed declaration', 'compatibilitytools.d/broken/compatibilitytool.vdf', '"compatibilitytools" { "compat_tools" {'],
  ['an unexpected layout', 'compatibilitytools.d/odd/compatibilitytool.vdf', '"something" { }'],
])('refuses a custom tool with %s', async (_label, path, body) => {
  const f = await steamFixture();
  await f.put(join(f.steam, path), body);
  await expect(observeSteamProton(f.install, f.context, f.bindings)).rejects.toThrow(/custom Steam compatibility tool/i);
});
it('refuses a system-wide custom tool that claims the selected name', async () => {
  const f = await steamFixture();
  await f.put(join(f.root, 'system-tools/shadow/compatibilitytool.vdf'),
    '"compatibilitytools" { "compat_tools" { "proton_fixture" { } } }');
  await expect(observeSteamProton(f.install, f.context, f.bindings)).rejects.toThrow(/selected Proton name/);
});

async function qualifiedFixture() {
  const f = await steamFixture();
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const { digest } = await import('../apply/mod-files');
  const observed = await observeSteamProton(f.install, f.context, f.bindings);
  const record = {
    releaseSha256: THEY_HUNGER.archive.sha256,
    engineSha256: digest(f.engine),
    buildId: '123',
    evidenceId: 'synthetic-only',
    binding: f.bindings[0],
    recorded: {
      toolBuildId: observed.toolBuildId,
      toolVersion: observed.toolVersion,
      launcherSha256: observed.launcherSha256,
      clientManifestSha256: observed.clientManifestSha256,
    },
  };
  return { f, record };
}
it('requires exact runner and engine evidence, and rechecks selection before a fixed Steam handoff', async () => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute, launchQualifiedMod } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const { EventEmitter } = await import('node:events');
  expect((await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [])).supported).toBe(false);
  expect(
    (await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [{ ...record, binding: { ...record.binding, appId: '998' } }]))
      .supported,
  ).toBe(false);
  const route = await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [record]);
  if (!route.supported) throw new Error(route.reason);
  const spawn = vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('spawn'));
    return child as import('node:child_process').ChildProcess;
  });
  expect(await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'x64', spawn, launchArgs: HUNGER_ARGS })).toEqual({
    ok: true,
  });
  expect(spawn).toHaveBeenCalledWith(f.context.launcherPath, ['-applaunch', '70', '-game', 'Hunger'], {
    cwd: f.game,
    shell: false,
    stdio: 'ignore',
  });
  expect(
    await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'arm64', spawn, launchArgs: HUNGER_ARGS }),
  ).toMatchObject({ ok: false, notStarted: true });
  expect(spawn).toHaveBeenCalledOnce();
  await f.put(
    f.configPath,
    (await readFile(f.configPath, 'utf8')).replace('proton_fixture', 'another_proton'),
  );
  expect(await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'x64', spawn, launchArgs: HUNGER_ARGS })).toMatchObject(
    {
      ok: false,
      notStarted: true,
    },
  );
  expect(spawn).toHaveBeenCalledOnce();
});

it('requires installed depot records and detects their change independently of build id', async () => {
  const f = await steamFixture();
  const before = await observeSteamProton(f.install, f.context, f.bindings);
  const manifest = f.install.manifestPath,
    original = await readFile(manifest, 'utf8');
  await f.put(manifest, original.replace('123456', '654321'));
  const after = await observeSteamProton(f.install, f.context, f.bindings);
  expect(after.gameDepotsSha256).not.toBe(before.gameDepotsSha256);
  await f.put(manifest, original.replace('"InstalledDepots" { "71" { "manifest" "123456" } }', ''));
  await expect(observeSteamProton(f.install, f.context, f.bindings)).rejects.toThrow(/configuration|depot/i);
});

it.each(['releaseSha256', 'engineSha256', 'buildId'] as const)('refuses mismatched qualification field %s', async (field) => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  expect(
    (await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [{ ...record, [field]: 'mismatch' }]))
      .supported,
  ).toBe(false);
});
it('refuses a different Proton line than the recorded one', async () => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const route = await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [{ ...record, binding: { name: 'proton_other', appId: '999' } }]);
  expect(route.supported).toBe(false);
});
it('keeps Play qualified across Steam client and Proton point updates (James, 2026-10-22)', async () => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  await f.put(join(f.steam, 'package/steam_client_ubuntu12.installed'), 'newer-client');
  await f.put(f.context.launcherPath, 'newer-wrapper');
  await f.put(join(f.tool, 'version'), 'fixture-proton-2\n');
  await f.put(join(f.tool, 'proton'), 'newer proton script');
  await f.put(join(f.library, 'steamapps/appmanifest_999.acf'),
    '"AppState" { "appid" "999" "installdir" "Proton Fixture" "StateFlags" "4" "buildid" "789" }');
  expect((await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [record])).supported).toBe(true);
});
it.each(['engine', 'proton', 'client', 'version', 'options', 'depots'])(
  'refuses %s drift before launching',
  async (field) => {
    const { f, record } = await qualifiedFixture();
    const { inspectSteamModRoute, launchQualifiedMod } = await import('./launch');
    const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
    const route = await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [record]);
    if (!route.supported) throw new Error(route.reason);
    if (field === 'engine') await f.put(join(f.game, 'hl.exe'), 'changed');
    if (field === 'proton') await f.put(join(f.tool, 'proton'), 'changed');
    if (field === 'client') await f.put(join(f.steam, 'package/steam_client_ubuntu12.installed'), 'changed');
    if (field === 'version') await f.put(join(f.tool, 'version'), 'changed');
    if (field === 'options')
      await f.put(
        f.userPath,
        (await readFile(f.userPath, 'utf8')).replace('"LaunchOptions" ""', '"LaunchOptions" "-game other"'),
      );
    if (field === 'depots')
      await f.put(
        f.install.manifestPath,
        (await readFile(f.install.manifestPath, 'utf8')).replace('123456', '654321'),
      );
    const spawn = vi.fn();
    expect(
      await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'x64', spawn, launchArgs: HUNGER_ARGS }),
    ).toMatchObject({
      ok: false,
      notStarted: true,
    });
    expect(spawn).not.toHaveBeenCalled();
  },
);
it('does not qualify native Linux or 64-bit Windows engines for the x86 mod libraries', async () => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const { digest } = await import('../apply/mod-files');
  for (const bytes of [Buffer.from('\x7fELF native engine'), Buffer.from(f.engine)]) {
    if (bytes.length === f.engine.length) bytes.writeUInt16LE(0x8664, 68);
    await f.put(join(f.game, 'hl.exe'), bytes);
    expect(
      (
        await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [
          { ...record, engineSha256: digest(bytes) },
        ])
      ).supported,
    ).toBe(false);
  }
});
it.each(['engine', 'build'])('refuses a late %s update during Steam re-observation', async (field) => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute, launchQualifiedMod } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const module = await import('./steam-proton');
  const route = await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [record]);
  if (!route.supported) throw new Error(route.reason);
  const original = module.observeSteamProton;
  const spy = vi.spyOn(module, 'observeSteamProton').mockImplementationOnce(async (...args) => {
    const observation = await original(...args);
    if (field === 'engine') await f.put(join(f.game, 'hl.exe'), 'updated while checking Steam');
    else
      await f.put(
        f.install.manifestPath,
        (await readFile(f.install.manifestPath, 'utf8')).replace('"buildid" "123"', '"buildid" "124"'),
      );
    return observation;
  });
  const spawn = vi.fn();
  try {
    expect(
      await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'x64', spawn, launchArgs: HUNGER_ARGS }),
    ).toMatchObject({
      ok: false,
      notStarted: true,
    });
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it('observes SteamOS clients whose installed-client file has a branch-specific name', async () => {
  const f = await steamFixture();
  await rm(join(f.steam, 'package/steam_client_ubuntu12.installed'));
  await f.put(join(f.steam, 'package/steam_client_steamdeck_publicbeta_steamrt64.installed'), 'deck client');
  const observed = await observeSteamProton(f.install, f.context, f.bindings);
  expect(observed.clientManifestSha256).toMatch(/^[a-f0-9]{64}$/);
});

it('launches with the release’s display mode on the Steam route', async () => {
  const { f, record } = await qualifiedFixture();
  const { inspectSteamModRoute, launchQualifiedMod } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  const { EventEmitter } = await import('node:events');
  const route = await inspectSteamModRoute(f.install, THEY_HUNGER, f.context, [record]);
  if (!route.supported) throw new Error(route.reason);
  const spawn = vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('spawn'));
    return child as import('node:child_process').ChildProcess;
  });
  const { modDisplayMode } = await import('./launch');
  await launchQualifiedMod(f.install, route, { platform: 'linux', arch: 'x64', spawn, launchArgs: HUNGER_ARGS, display: modDisplayMode(THEY_HUNGER, { width: 3840, height: 2160 }) });
  expect(spawn).toHaveBeenCalledWith(f.context.launcherPath, ['-applaunch', '70', '-game', 'Hunger', '-w', '1440', '-h', '1080'], expect.anything());
});
