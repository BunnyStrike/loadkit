import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { regularBytes, syncDirectory } from '../apply/mod-files';
import type { QueueResult, SteamChange } from '../steam/closed-changes';
import type { ModSetup } from '../../shared/mods';
import type { ProtonBinding } from './steam-proton';
import { configNode, selectedProton, strictSteamConfig, type SteamConfig } from './steam-config';
import type { ModInstallation } from './installation';

const MAPPING_PATH = ['installconfigstore', 'software', 'valve', 'steam', 'compattoolmapping'];

/** Locates `"key" {` objects by path in Steam text VDF, with byte offsets. Mirrors strictSteamConfig's
 *  grammar; callers re-parse the result with it, so a scanner mistake can only refuse, never corrupt. */
function locate(text: string, path: readonly string[]): { open: number; close: number } | null {
  let offset = 0;
  const skip = () => {
    while (offset < text.length) {
      if (/\s/.test(text[offset])) offset++;
      else if (text.startsWith('//', offset)) while (offset < text.length && text[offset] !== '\n') offset++;
      else break;
    }
  };
  const quoted = () => {
    skip();
    if (text[offset++] !== '"') throw new Error('Invalid Steam configuration');
    let value = '';
    while (offset < text.length) {
      const c = text[offset++];
      if (c === '"') return value;
      value += c === '\\' ? text[offset++] : c;
    }
    throw new Error('Incomplete Steam configuration');
  };
  // Returns the closing-brace offset of the object whose body starts at `offset`.
  const walk = (depth: number, trail: string[]): { open: number; close: number } | null => {
    let found: { open: number; close: number } | null = null;
    while (true) {
      skip();
      if (offset >= text.length) {
        if (depth) throw new Error('Incomplete Steam configuration');
        return found;
      }
      if (text[offset] === '}') {
        offset++;
        return found;
      }
      const key = quoted().toLowerCase();
      skip();
      if (text[offset] === '{') {
        const openAt = offset++;
        const here = [...trail, key];
        const inner = walk(depth + 1, here);
        if (here.length === path.length && here.every((k, i) => k === path[i])) found = { open: openAt, close: offset - 1 };
        else if (inner) found = inner;
      } else quoted();
    }
  };
  return walk(0, []);
}

function indentAt(text: string, at: number): string {
  const start = text.lastIndexOf('\n', at) + 1;
  return /^[\t ]*/.exec(text.slice(start))![0];
}

function without(config: SteamConfig): SteamConfig {
  const copy = structuredClone(config);
  let node = copy;
  for (const key of MAPPING_PATH.slice(0, -1)) node = configNode(node[key]);
  const mapping = node.compattoolmapping;
  if (mapping && typeof mapping !== 'string') {
    delete mapping['70'];
    if (!Object.keys(mapping).length) delete node.compattoolmapping;
  }
  return copy;
}

/** Adds Half-Life's per-game compatibility selection to config.vdf text, changing nothing else. */
export function withProtonSelection(text: string, binding: ProtonBinding): string {
  if (text.includes('\r\n')) throw new Error('Steam’s settings file uses an unexpected format, so Loadkit will not edit it.');
  const before = strictSteamConfig(text);
  let steamNode = before;
  for (const key of MAPPING_PATH.slice(0, -1)) steamNode = configNode(steamNode[key]);
  const existing = steamNode.compattoolmapping;
  if (existing !== undefined && (typeof existing === 'string' || existing['70'] !== undefined))
    throw new Error('Half-Life already has a compatibility tool selected in Steam.');
  if (!/^[a-z0-9_]{1,64}$/.test(binding.name)) throw new Error('Invalid compatibility tool name');
  const mapping = locate(text, MAPPING_PATH);
  const steam = locate(text, MAPPING_PATH.slice(0, -1));
  if (!steam) throw new Error('Steam configuration is missing its settings section.');
  let next: string;
  if (mapping) {
    const pad = indentAt(text, mapping.open) + '\t';
    const entry = `\n${pad}"70"\n${pad}{\n${pad}\t"name"\t\t"${binding.name}"\n${pad}\t"config"\t\t""\n${pad}\t"priority"\t\t"250"\n${pad}}`;
    next = text.slice(0, mapping.open + 1) + entry + text.slice(mapping.open + 1);
  } else {
    const pad = indentAt(text, steam.open) + '\t';
    const entry = `\n${pad}"CompatToolMapping"\n${pad}{\n${pad}\t"70"\n${pad}\t{\n${pad}\t\t"name"\t\t"${binding.name}"\n${pad}\t\t"config"\t\t""\n${pad}\t\t"priority"\t\t"250"\n${pad}\t}\n${pad}}`;
    next = text.slice(0, steam.open + 1) + entry + text.slice(steam.open + 1);
  }
  const after = strictSteamConfig(next);
  if (selectedProton(next) !== binding.name || JSON.stringify(without(after)) !== JSON.stringify(without(before)))
    throw new Error('Steam configuration could not be changed safely.');
  return next;
}

/** Removes Half-Life's selection only while it is still exactly the one Loadkit added. */
export function withoutProtonSelection(text: string, binding: ProtonBinding): string {
  if (selectedProton(text) !== binding.name) throw new Error('Half-Life’s Steam compatibility setting has changed since Loadkit set it.');
  const entry = locate(text, [...MAPPING_PATH, '70']);
  if (!entry) throw new Error('Steam configuration could not be changed safely.');
  const keyAt = text.lastIndexOf('"70"', entry.open);
  const lineStart = text.lastIndexOf('\n', keyAt);
  const next = text.slice(0, lineStart) + text.slice(entry.close + 1);
  const before = strictSteamConfig(text);
  if (JSON.stringify(without(strictSteamConfig(next))) !== JSON.stringify(without(before)))
    throw new Error('Steam configuration could not be changed safely.');
  return next;
}

/** The compatibility tool Steam has for Half-Life, or null when it has none. Throws on a file that is not plain. */
export function currentTool(text: string): string | null {
  strictSteamConfig(text);
  try {
    return selectedProton(text);
  } catch {
    return null;
  }
}

/** Linux: a running Steam client keeps its settings in memory and rewrites config.vdf on exit. */
export async function steamClientRunning(proc = '/proc'): Promise<boolean> {
  for (const pid of await readdir(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const comm = (await readFile(join(proc, pid, 'comm'), 'utf8')).trim();
      if (comm === 'steam' || comm === 'steamwebhelper') return true;
    } catch {
      // Processes exit while being scanned.
    }
  }
  return false;
}

async function writeJsonDurably(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    await syncDirectory(dirname(path));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Reads config.vdf only if it is plain UTF-8 that survives a round trip; otherwise rewriting it could
 *  silently change bytes outside the one entry Loadkit adds. */
async function readSteamConfig(steamRoot: string): Promise<{ path: string; bytes: Buffer; text: string }> {
  if (steamRoot.includes('/.var/app/')) throw new Error('Flatpak Steam is not supported for this mod yet.');
  const path = join(steamRoot, 'config/config.vdf');
  const bytes = await regularBytes(path, 2 * 1024 * 1024);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('Steam’s settings file has unexpected characters, so Loadkit will not edit it.');
  return { path, bytes, text };
}

export interface SteamSetupContext {
  steamRoot: string;
  running?: () => Promise<boolean>;
  /** Plain words for why Steam cannot be restarted to make the change (see restartBlockedReason); set means "not while Steam is running". */
  restartBlocked?: string | null;
}
/** What changing Half-Life's selection needs: where to remember the tool it had before, and the way to change Steam's files. */
export interface SteamChangeContext extends SteamSetupContext {
  previousFile: string;
  queue: (changes: SteamChange[]) => Promise<QueueResult>;
}

/** Steps the user (or Loadkit) must complete before the Steam/Proton route can qualify. */
export async function inspectSteamSetup(
  install: ModInstallation,
  binding: ProtonBinding,
  context: SteamSetupContext,
): Promise<ModSetup> {
  let selection: string | null = null;
  // Offer to write only when the exact edit would succeed: no Half-Life entry yet and a clean file.
  let editable = false;
  let note: string | undefined;
  try {
    const { text } = await readSteamConfig(context.steamRoot);
    try {
      selection = selectedProton(text);
    } catch {
      selection = null;
    }
    try {
      withProtonSelection(text, binding);
      editable = true;
    } catch (error) {
      if (selection === null) note = error instanceof Error ? error.message : undefined;
    }
  } catch (error) {
    note = error instanceof Error ? error.message : 'Steam’s settings could not be read.';
  }
  let windowsFiles = false;
  try {
    windowsFiles = (await stat(join(install.canonicalRoot, 'hl.exe'))).isFile();
  } catch {
    windowsFiles = false;
  }
  let launchOptions: boolean | null = true;
  try {
    for (const user of (await readdir(join(context.steamRoot, 'userdata'))).filter((u) => /^[1-9][0-9]*$/.test(u))) {
      let node = strictSteamConfig(
        (await regularBytes(join(context.steamRoot, 'userdata', user, 'config/localconfig.vdf'), 2 * 1024 * 1024)).toString('utf8'),
      );
      for (const key of ['userlocalconfigstore', 'software', 'valve', 'steam']) node = configNode(node[key]);
      const apps = node.apps === undefined ? {} : configNode(node.apps);
      const game = apps['70'] === undefined ? {} : configNode(apps['70']);
      if (game.launchoptions !== undefined && game.launchoptions !== '') launchOptions = false;
    }
  } catch {
    launchOptions = null;
  }
  const running = await (context.running ?? steamClientRunning)();
  const label = binding.name.replace(/^proton_(\d+)$/, 'Proton $1.0');
  return {
    steps: [
      {
        id: 'proton',
        done: selection === binding.name,
        label:
          selection && selection !== binding.name
            ? `Half-Life uses a different compatibility tool. In Steam: Half-Life → Properties → Compatibility → choose ${label}.`
            : `In Steam: Half-Life → Properties → Compatibility → turn on “Force the use of a specific Steam Play compatibility tool” → ${label}.`,
      },
      {
        id: 'windows-files',
        done: windowsFiles,
        label: 'Let Steam download the Windows version of Half-Life (it starts after the compatibility change).',
      },
      {
        id: 'launch-options',
        done: launchOptions === true,
        label:
          launchOptions === null
            ? 'Loadkit could not read Half-Life’s Launch Options. Check they are empty in Steam (Properties → General).'
            : 'Clear Half-Life’s Launch Options in Steam (Properties → General).',
      },
    ],
    // With Steam open the change restarts Steam briefly (see steam/closed-changes-queue.ts): offered only where that can work.
    canConfigure: editable && !(running && context.restartBlocked),
    steamRunning: running,
    ...(note ? { note } : running && context.restartBlocked && editable ? { note: context.restartBlocked } : {}),
  };
}

const previousSchema = z
  .object({ version: z.literal(1), previous: z.object({ name: z.string() }).strict().nullable(), set: z.string() })
  .strict();
async function readPrevious(file: string) {
  try {
    return previousSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Loadkit’s note of Half-Life’s earlier compatibility tool could not be read.');
  }
}

/** Selects the qualified Proton for Half-Life in config.vdf, restarting Steam briefly when it is open. The tool Steam had
 *  before is noted first (once) so removing the last mod can put it back. */
export async function configureSteamProton(binding: ProtonBinding, context: SteamChangeContext): Promise<{ restarting: boolean; needsRestart?: true }> {
  const { text } = await readSteamConfig(context.steamRoot);
  withProtonSelection(text, binding); // the exact edit must be possible before anything is noted or queued
  const existing = await readPrevious(context.previousFile);
  const now = currentTool(text);
  const previous = existing ? existing.previous : now === null ? null : { name: now };
  await writeJsonDurably(context.previousFile, { version: 1, previous, set: binding.name });
  const result = await context.queue([{ kind: 'compat', appId: '70', tool: { name: binding.name } }]);
  if (!result.ok) {
    if (!existing) await rm(context.previousFile, { force: true });
    if (result.needsRestart) return { restarting: false, needsRestart: true };
    throw new Error(result.reason);
  }
  return { restarting: result.restarting };
}

/** Puts Half-Life's compatibility tool back to what it was before Loadkit set it, if it is still what Loadkit set. `alongside`:
 *  other Steam changes that belong to the same removal (the mod's tile), made in the same batch so Steam restarts once. */
export async function restoreSteamProton(context: SteamChangeContext, alongside: SteamChange[] = []): Promise<{ restarting: boolean; needsRestart?: true }> {
  const record = await readPrevious(context.previousFile);
  let compat: SteamChange[] = [];
  if (record) {
    const { text } = await readSteamConfig(context.steamRoot);
    if (currentTool(text) === record.set) compat = [{ kind: 'compat', appId: '70', tool: record.previous }];
    else await rm(context.previousFile, { force: true }); // the person changed it since: leave their choice alone
  }
  const changes = [...compat, ...alongside];
  if (!changes.length) return { restarting: false };
  const result = await context.queue(changes);
  if (!result.ok) {
    if (result.needsRestart) return { restarting: false, needsRestart: true };
    throw new Error(result.reason);
  }
  // With a restart the record stays until the next call finds the tool no longer matches it.
  if (!result.restarting && compat.length) await rm(context.previousFile, { force: true });
  return { restarting: result.restarting };
}

/** Whether removing the last mod has a Steam setting to put back (it is still what Loadkit set). Reads only. */
export async function restoreNeedsSteamChange(context: SteamChangeContext): Promise<boolean> {
  try {
    const record = await readPrevious(context.previousFile);
    return !!record && currentTool((await readSteamConfig(context.steamRoot)).text) === record.set;
  } catch {
    return false;
  }
}
