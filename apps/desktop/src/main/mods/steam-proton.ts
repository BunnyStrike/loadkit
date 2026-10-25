import { lstat, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { digest, regularBytes } from '../apply/mod-files';
import { revalidateInstallation, type ModInstallation } from './installation';
import { configNode, selectedProton, strictSteamConfig, type SteamConfig } from './steam-config';

/** Official name-to-app mapping must come from device qualification, never folder-name guessing. */
export interface ProtonBinding {
  name: string;
  appId: string;
}
/** Valve's own Proton tools, newest first: the name Steam stores in config.vdf and the Steam app that ships it.
 *  Proton 11's pair was read from Steam's compatibility-tool manifest (app 891390) on James's Steam Machine on 2026-10-22.
 *  The others are Valve's published app IDs and have not been read from a device. A wrong ID can only refuse: Steam must
 *  hold an installed app with that ID whose manifest is a Proton layer. Never infer a pair from a folder name.
 *  `automatic: false` tools (rolling builds) are never picked for the user, only honored when they chose them. */
export const OFFICIAL_PROTON: readonly (ProtonBinding & { automatic: boolean })[] = [
  { name: 'proton_11', appId: '4628710', automatic: true },
  { name: 'proton_10', appId: '3658110', automatic: true },
  { name: 'proton_9', appId: '2805730', automatic: true },
  { name: 'proton_8', appId: '2348590', automatic: true },
  { name: 'proton_7', appId: '1887720', automatic: true },
  { name: 'proton_experimental', appId: '1493710', automatic: false },
  { name: 'proton_hotfix', appId: '2180100', automatic: false },
];
export interface SteamProtonContext {
  steamRoot: string;
  nativeSteamRoot: string;
  launcherPath: string;
  /** System-wide custom-tool folders; defaults to Steam's standard locations. */
  systemCompatDirs?: readonly string[];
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
/** Steam's system-wide custom-tool folders. `STEAM_EXTRA_COMPAT_TOOLS_PATHS` is read by the caller. */
export const SYSTEM_COMPAT_DIRS = ['/usr/share/steam/compatibilitytools.d', '/usr/local/share/steam/compatibilitytools.d'];
/** A custom tool is harmless unless it claims the selected official name or alias, which would let it
 *  shadow that Proton. Unreadable or malformed declarations refuse: their claim cannot be ruled out. */
export async function refuseShadowingTools(selection: string, dirs: readonly string[]): Promise<void> {
  const wanted = selection.toLowerCase();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (entries.length > 256) throw new Error('Too many custom Steam compatibility tools to verify.');
    for (const entry of entries) {
      let declaration: string;
      try {
        declaration = await text(join(dir, entry, 'compatibilitytool.vdf'));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue; // Steam ignores folders without a declaration.
        throw new Error('A custom Steam compatibility tool could not be verified.');
      }
      let tools: SteamConfig;
      try {
        tools = configNode(configNode(strictSteamConfig(declaration).compatibilitytools).compat_tools);
      } catch {
        throw new Error('A custom Steam compatibility tool could not be verified.');
      }
      for (const [name, tool] of Object.entries(tools)) {
        const aliases = typeof tool === 'string' ? '' : typeof tool.aliases === 'string' ? tool.aliases : '';
        if (name === wanted || aliases.toLowerCase().split(/[\s,]+/).includes(wanted))
          throw new Error('A custom Steam compatibility tool uses the selected Proton name. Remove it to use this route.');
      }
    }
  }
}
/** Recorded for reference only. The installed-client file is named per branch and runtime
 *  (`steam_client_ubuntu12`, `steam_client_steamdeck_publicbeta_steamrt64`, …), so hash all of them. */
async function clientManifestDigest(root: string): Promise<string> {
  let names: string[] = [];
  try {
    names = (await readdir(join(root, 'package'))).filter((n) => /^steam_client_[a-z0-9_]+\.installed$/.test(n)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const parts: [string, string][] = [];
  for (const name of names.slice(0, 16)) parts.push([name, digest(await regularBytes(join(root, 'package', name), 2 * 1024 * 1024))]);
  return digest(Buffer.from(JSON.stringify(parts)));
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
    throw new Error('The selected Steam compatibility tool has not been qualified for this mod.');
  const binding = matches[0];
  await refuseShadowingTools(selection, [join(root, 'compatibilitytools.d'), ...(context.systemCompatDirs ?? SYSTEM_COMPAT_DIRS)]);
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
    clientManifestSha256: await clientManifestDigest(root),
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

const bindingOf = ({ name, appId }: ProtonBinding): ProtonBinding => ({ name, appId });
/** Steam app IDs that are installed in some Steam library (an appmanifest is there). Unreadable data counts as none. */
async function installedApps(steamRoot: string): Promise<Set<string>> {
  const found = new Set<string>();
  const libraries = [steamRoot];
  try {
    const folders = configNode(strictSteamConfig(await text(join(steamRoot, 'steamapps/libraryfolders.vdf'))).libraryfolders);
    for (const [key, node] of Object.entries(folders)) {
      const path = /^\d+$/.test(key) ? configNode(node).path : undefined;
      if (typeof path === 'string' && path.startsWith('/')) libraries.push(path);
    }
  } catch {
    // Without a library list only Steam's own folder is checked.
  }
  for (const library of libraries.slice(0, 64))
    for (const tool of OFFICIAL_PROTON)
      try {
        if ((await lstat(join(library, 'steamapps', `appmanifest_${tool.appId}.acf`))).isFile()) found.add(tool.appId);
      } catch {
        // Not installed in this library.
      }
  return found;
}
/**
 * The Proton Loadkit runs a mod on. Half-Life has one compatibility setting for every mod, so the Proton it already uses wins when it
 * is one of Valve's own, or one the release was tested on: the mod plays on it (with the "Proton version" note when it is not the
 * tested one) and nothing in Steam is changed. Only when nothing usable is selected does setup choose: the newest tested setup's
 * Proton (a mod runs the way it was tested), otherwise the newest official Proton that is installed (or, with none, the newest one,
 * for Loadkit to ask Steam for). `null` when Half-Life has a tool selected that is not one of Valve's own and nothing was tested.
 */
export async function chooseProton(release: { tested: readonly { proton: ProtonBinding }[] }, steamRoot: string): Promise<ProtonBinding | null> {
  let selection: string | null = null;
  try {
    selection = selectedProton(await text(join(steamRoot, 'config/config.vdf')));
  } catch {
    // Nothing explicit is selected (or Steam's settings are unreadable, which route inspection reports on its own).
  }
  if (selection !== null) {
    const chosen = OFFICIAL_PROTON.find((tool) => tool.name === selection) ?? release.tested.find((t) => t.proton.name === selection)?.proton;
    if (chosen) return bindingOf(chosen);
  }
  if (release.tested[0]) return bindingOf(release.tested[0].proton);
  if (selection !== null) return null;
  const installed = await installedApps(steamRoot);
  const automatic = OFFICIAL_PROTON.filter((tool) => tool.automatic);
  return bindingOf(automatic.find((tool) => installed.has(tool.appId)) ?? automatic[0]);
}
