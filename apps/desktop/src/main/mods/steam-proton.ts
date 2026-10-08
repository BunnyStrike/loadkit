import { lstat, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { digest, regularBytes } from '../apply/mod-files';
import { revalidateInstallation, type ModInstallation } from './installation';
import { configNode, selectedProton, strictSteamConfig } from './steam-config';

/** Official name-to-app mapping must come from device qualification, never folder-name guessing. */
export interface ProtonBinding {
  name: string;
  appId: string;
}
export interface SteamProtonContext {
  steamRoot: string;
  nativeSteamRoot: string;
  launcherPath: string;
}
export interface SteamProtonObservation {
  steamRoot: string;
  launcherPath: string;
  launcherSha256: string;
  clientManifestSha256: string;
  selection: string;
  toolAppId: string;
  toolRoot: string;
  toolBuildId: string;
  toolVersion: string;
  toolManifestSha256: string;
  protonSha256: string;
  prefix: string;
  configurationSha256: string;
  gameDepotsSha256: string;
}
const text = async (path: string) => (await regularBytes(path, 2 * 1024 * 1024)).toString('utf8');
async function containedDirectory(base: string, relative: string): Promise<string> {
  if (!relative || relative.includes('\\')) throw new Error('Invalid Steam directory');
  const path = resolve(base, relative);
  if (!path.startsWith(base + sep) || (await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw new Error('Steam directory is outside its library or uses a link');
  return path;
}
/** Read only: no Proton invocation, prefix creation, Steam setting edits or fallback to a GOG runner. */
export async function observeSteamProton(
  install: ModInstallation,
  context: SteamProtonContext,
  bindings: readonly ProtonBinding[],
): Promise<SteamProtonObservation> {
  await revalidateInstallation(install);
  const root = await realpath(context.steamRoot);
  if (root !== (await realpath(context.nativeSteamRoot)) || root.includes('/.var/app/'))
    throw new Error(
      'This launch candidate requires the native Steam installation. Flatpak is not qualified.',
    );
  const config = await text(join(root, 'config/config.vdf'));
  const selection = selectedProton(config);
  const matches = bindings.filter((b) => b.name === selection && /^[1-9][0-9]{0,9}$/.test(b.appId));
  if (matches.length !== 1)
    throw new Error('The selected Steam compatibility tool has not been qualified for They Hunger.');
  const binding = matches[0];
  // Custom tools can shadow official names. Refuse them in this first native-official candidate.
  try {
    if ((await readdir(join(root, 'compatibilitytools.d'))).length)
      throw new Error('Custom Steam compatibility tools require separate qualification.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const libraryText = await text(join(root, 'steamapps/libraryfolders.vdf'));
  const libraries = new Set([root]);
  const folderNodes = configNode(strictSteamConfig(libraryText).libraryfolders);
  for (const [key, node] of Object.entries(folderNodes)) {
    if (!/^\d+$/.test(key)) continue;
    const path = configNode(node).path;
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Invalid Steam library');
    libraries.add(await realpath(path));
  }
  if (libraries.size > 64) throw new Error('Steam library count limit');
  const tools: { root: string; buildId: string }[] = [];
  const games: string[] = [];
  let gameDepotsSha256 = '';
  for (const library of libraries) {
    for (const appId of ['70', binding.appId]) {
      let manifest: string;
      try {
        manifest = await text(join(library, 'steamapps', `appmanifest_${appId}.acf`));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const state = configNode(strictSteamConfig(manifest).appstate);
      if (
        state.appid !== appId ||
        typeof state.installdir !== 'string' ||
        state.stateflags !== '4' ||
        typeof state.buildid !== 'string'
      )
        throw new Error('Steam game or compatibility tool is not fully installed.');
      const directory = await containedDirectory(join(library, 'steamapps/common'), state.installdir);
      if (appId === '70') {
        const depots = configNode(state.installeddepots);
        if (
          !Object.keys(depots).length ||
          Object.entries(depots).some(
            ([id, depot]) => !/^\d+$/.test(id) || !/^\d+$/.test(String(configNode(depot).manifest)),
          )
        )
          throw new Error('Installed Half-Life depot records are unavailable.');
        gameDepotsSha256 = digest(Buffer.from(JSON.stringify(depots)));
        games.push(directory);
      } else tools.push({ root: directory, buildId: state.buildid });
    }
  }
  if (games.length !== 1 || games[0] !== install.canonicalRoot || tools.length !== 1)
    throw new Error('Steam must resolve one matching Half-Life installation and one selected Proton build.');
  const tool = tools[0];
  const toolManifest = await text(join(tool.root, 'toolmanifest.vdf'));
  if (configNode(strictSteamConfig(toolManifest).manifest).compatmanager_layer_name !== 'proton')
    throw new Error('The selected Steam tool is not a verified Proton layer.');
  const toolVersion = (await text(join(tool.root, 'version'))).trim();
  if (!toolVersion || toolVersion.length > 256 || /[\x00-\x1f]/.test(toolVersion))
    throw new Error('Proton version is unavailable.');
  // Existing per-app launch options can redirect the game or override -game. Do not edit them.
  const users = (await readdir(join(root, 'userdata'))).filter((id) => /^[1-9][0-9]*$/.test(id));
  if (!users.length || users.length > 128) throw new Error('Steam user launch settings are unavailable.');
  const settings: string[] = [];
  for (const user of users.sort()) {
    const local = await text(join(root, 'userdata', user, 'config/localconfig.vdf'));
    let node = strictSteamConfig(local);
    for (const key of ['userlocalconfigstore', 'software', 'valve', 'steam']) node = configNode(node[key]);
    const apps = node.apps === undefined ? {} : configNode(node.apps);
    const game = apps['70'] === undefined ? {} : configNode(apps['70']);
    if (game.launchoptions !== undefined && game.launchoptions !== '')
      throw new Error('Clear Half-Life’s custom launch options in Steam before using this mod launch route.');
    settings.push(user, local);
  }
  const launcherPath = await realpath(context.launcherPath);
  const prefix = join(dirname(install.manifestPath), 'compatdata/70/pfx');
  return {
    steamRoot: root,
    launcherPath,
    launcherSha256: digest(await regularBytes(launcherPath, 2 * 1024 * 1024)),
    clientManifestSha256: digest(
      await regularBytes(join(root, 'package/steam_client_ubuntu12.installed'), 2 * 1024 * 1024),
    ),
    selection,
    toolAppId: binding.appId,
    toolRoot: tool.root,
    toolBuildId: tool.buildId,
    toolVersion,
    toolManifestSha256: digest(Buffer.from(toolManifest)),
    protonSha256: digest(await regularBytes(join(tool.root, 'proton'), 2 * 1024 * 1024)),
    prefix,
    gameDepotsSha256,
    configurationSha256: digest(Buffer.from(JSON.stringify([config, libraryText, settings]))),
  };
}
