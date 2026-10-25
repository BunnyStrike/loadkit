import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { regularBytes, syncDirectory } from '../apply/mod-files';
import { STEAM_CHANGE_COPY, VERSIONED_APPIMAGE_TILE_COPY, tileNameClashCopy, type SteamChangeResult } from '../../shared/mods';
import { currentTool, steamClientRunning, withProtonSelection, withoutProtonSelection } from '../mods/steam-setup';
import { bigPictureAppId, gridAppId } from './appid';
import { iconGridPath, pushArtwork, removeArtwork, type ArtMap, type ArtworkDeps } from './artwork';
import { addEntry, emptyShortcuts, findByName, getCI, isValid, parse, removeEntry, serialize, strCI, type ShortcutEntry, type ShortcutsObject } from './vdf';

/**
 * Changing Steam's own files (config.vdf's compat mapping, shortcuts.vdf's mod tiles) safely.
 *
 * WHY A RESTART. Steam keeps both files in memory and rewrites them when it exits, so an edit made
 * while it runs is lost. While it runs, the change is queued and a helper (below) closes Steam,
 * applies the change, brings Steam back and CHECKS the change survived; if not, it puts both files
 * back from the backups it took first. When Steam is already closed the same backup, apply, verify
 * and restore happen right here with no restart.
 *
 * WHO DOES WHAT. The shell helper only orchestrates (waits, `steam -shutdown`, starts things). Every
 * file operation is Loadkit's own code, run by the helper as `<AppImage> --steam-changes=<mode>
 * <change-file>` (see runSteamChangesCli), so the same code and tests cover the restart and
 * no-restart paths. The change file lives in `<userData>/steam-changes/` and is validated on read;
 * nothing in it can name a path, so the helper can only ever touch the Steam folder Loadkit itself
 * resolved.
 */

const ENTRY_VALUE = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const changeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('compat'), appId: z.string().regex(/^[1-9][0-9]{0,9}$/), tool: z.object({ name: z.string().regex(/^[a-z0-9_]{1,64}$/) }).strict().nullable() }).strict(),
  z.object({
    kind: z.literal('shortcut-add'),
    entry: z.object({ AppName: z.string().min(1).max(256), Exe: z.string().min(1).max(4096), LaunchOptions: z.string().max(8192) }).catchall(ENTRY_VALUE),
    artwork: z.record(z.string(), z.object({ url: z.string().optional(), ref: z.string().optional(), source: z.string().optional(), anchor: z.string().optional(), motionUrl: z.string().optional() }).strict()),
  }).strict(),
  z.object({ kind: z.literal('shortcut-remove'), appName: z.string().min(1).max(256), launchOptions: z.string().max(8192).optional(), exe: z.string().min(1).max(4096).optional() }).strict(),
]);
const changeFileSchema = z.object({ version: z.literal(1), id: z.string().uuid(), steamRoot: z.string().min(1), changes: z.array(changeSchema).min(1).max(32) }).strict();
const resultSchema = z.object({ ok: z.boolean(), reason: z.string().optional() }).strict();
const manifestSchema = z.object({ version: z.literal(1), files: z.array(z.object({ key: z.string(), existed: z.boolean() }).strict()) }).strict();

export type SteamChange =
  | { kind: 'compat'; appId: string; tool: { name: string } | null }
  | { kind: 'shortcut-add'; entry: ShortcutEntry; artwork: ArtMap }
  /** `launchOptions` and `exe`: remove only a tile with this name AND these launch options AND this Exe, so a tile the person made is left alone. */
  | { kind: 'shortcut-remove'; appName: string; launchOptions?: string; exe?: string };
/** `needsRestart`: nothing was done because Steam is running and the person has not agreed to a restart. */
export type QueueResult = { ok: true; restarting: boolean } | { ok: false; reason: string; needsRestart?: true };
/** `refused`: the change was turned down at the last moment with nothing written; it carries its own reason. */
export type Outcome = 'ok' | 'failed' | 'unrestored' | 'steam-wont-close' | 'refused';

/** The change was unsafe or unsupported before anything was touched; its message is plain words for the person. */
export class Refusal extends Error {}
/** Tiles and the relaunch need a stable path (`Loadkit-x86_64.AppImage`): `Loadkit-<x.y.z>…AppImage` moves with every update. */
export const isVersionedAppImage = (path: string) => /Loadkit-\d+\.\d+\.\d+[^/]*\.AppImage$/.test(path);

export interface ChangeFs {
  /** null when the file does not exist. Refuses links and anything large. */
  read(path: string): Promise<Buffer | null>;
  /** Durable atomic replace (temp, fsync, rename), keeping an existing file's mode. */
  write(path: string, bytes: Buffer): Promise<void>;
  remove(path: string): Promise<void>;
  list(path: string): Promise<string[]>;
}
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
export const nodeFs: ChangeFs = {
  async read(path) {
    try {
      return await regularBytes(path, 4 * 1024 * 1024);
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
  },
  async write(path, bytes) {
    const dir = dirname(path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const mode = await stat(path).then((s) => s.mode & 0o777, () => 0o600);
    const temp = join(dir, `.loadkit-${randomUUID()}.tmp`);
    try {
      const handle = await open(temp, 'wx', mode);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, path);
      await syncDirectory(dir);
    } catch (e) {
      await rm(temp, { force: true });
      throw e;
    }
  },
  remove: (path) => rm(path, { recursive: true, force: true }),
  list: (path) => readdir(path).catch((e) => (missing(e) ? [] : Promise.reject(e))),
};

export interface ClosedChangeContext {
  userData: string;
  /** The Steam folder Loadkit resolved. A change file naming any other folder is refused. */
  steamRoot: string | null;
  /** $APPIMAGE: the stable path a Loadkit tile must run. Absent in a dev run. */
  appImage?: string;
  fs?: ChangeFs;
  running?: () => Promise<boolean>;
  /** Fetches and writes grid artwork for shortcut-add, deletes it for shortcut-remove. */
  art?: ArtworkDeps;
  newId?: () => string;
}
export const fsOf = (c: ClosedChangeContext) => c.fs ?? nodeFs;
export const isRunning = (c: ClosedChangeContext) => (c.running ?? steamClientRunning)();
export const changesDir = (c: ClosedChangeContext) => join(c.userData, 'steam-changes');
export const backupDir = (c: ClosedChangeContext, id: string) => join(changesDir(c), `${id}.backup`);
const resultFile = (c: ClosedChangeContext, id: string) => join(changesDir(c), `${id}.result.json`);

export interface Plan { id: string; root: string; changes: SteamChange[] }
const CONFIG_KEY = 'config';
const keyPath = (root: string, key: string) =>
  key === CONFIG_KEY ? join(root, 'config/config.vdf') : join(root, 'userdata', key.slice('shortcuts:'.length), 'config/shortcuts.vdf');
const backupName = (key: string) => (key === CONFIG_KEY ? 'config.vdf' : `shortcuts-${key.slice('shortcuts:'.length)}.vdf`);

/** What makes an entry this tile and not another that shares its name. */
const tileOf = (entry: ShortcutEntry) => ({ exe: strCI(entry, 'Exe'), launchOptions: strCI(entry, 'LaunchOptions') });

export function revive(change: z.infer<typeof changeSchema>): SteamChange {
  if (change.kind !== 'shortcut-add') return change;
  const entry: ShortcutEntry = { ...change.entry };
  for (const key of Object.keys(entry)) if (key.toLowerCase() === 'lastplaytime' && typeof entry[key] === 'string') entry[key] = new Date(entry[key] as string);
  return { ...change, entry, artwork: change.artwork as ArtMap };
}

/** The compat text after one change; refuses (Refusal) rather than guessing when Steam's file is not plain. */
function compatText(text: string, change: Extract<SteamChange, { kind: 'compat' }>): string {
  if (change.appId !== '70') throw new Refusal('Loadkit only changes Half-Life’s compatibility tool.');
  const now = currentTool(text);
  if ((change.tool?.name ?? null) === now) return text;
  const bare = now === null ? text : withoutProtonSelection(text, { name: now, appId: change.appId });
  return change.tool ? withProtonSelection(bare, { name: change.tool.name, appId: change.appId }) : bare;
}

interface Staged {
  keys: string[];
  /** Original bytes by key (null: the file does not exist). */
  before: Map<string, Buffer | null>;
  /** The new config.vdf, or null when no compat change was asked for. */
  config: string | null;
  users: { id: string; key: string; obj: ShortcutsObject }[];
}
/** Reads everything and works out the new config.vdf, writing nothing. Anything unsafe throws Refusal. */
export async function stage(plan: Plan, ctx: ClosedChangeContext): Promise<Staged> {
  const fs = fsOf(ctx);
  if (plan.root.includes('/.var/app/')) throw new Refusal('Flatpak Steam is not supported for this yet.');
  const apps = plan.changes.flatMap((c) => (c.kind === 'compat' ? [c.appId] : []));
  if (new Set(apps).size !== apps.length) throw new Refusal('Loadkit makes one compatibility change per game at a time.');
  const stable = ctx.appImage?.trim();
  for (const c of plan.changes) {
    if (c.kind !== 'shortcut-add') continue;
    const exe = strCI(c.entry, 'Exe').replace(/^"(.*)"$/, '$1');
    if (stable && isVersionedAppImage(stable)) throw new Refusal(VERSIONED_APPIMAGE_TILE_COPY);
    if (!stable || exe !== stable) throw new Refusal('Loadkit can only add a tile that opens Loadkit itself from its own AppImage.');
    if (getCI(c.entry, 'AllowDesktopConfig') !== false) throw new Refusal('A Loadkit tile must not use Steam’s desktop controller layout.');
  }
  const tileNames = plan.changes.flatMap((c) => (c.kind === 'shortcut-add' ? [c.entry.AppName] : []));
  if (new Set(tileNames).size !== tileNames.length) throw new Refusal('Loadkit adds only one tile with the same name at a time.');
  const before = new Map<string, Buffer | null>();
  const keys = [CONFIG_KEY];
  const ids = (await fs.list(join(plan.root, 'userdata'))).filter((id) => /^[1-9][0-9]*$/.test(id)).sort();
  keys.push(...ids.map((id) => `shortcuts:${id}`));
  for (const key of keys) before.set(key, await fs.read(keyPath(plan.root, key)));
  let config: string | null = null;
  const compat = plan.changes.filter((c): c is Extract<SteamChange, { kind: 'compat' }> => c.kind === 'compat');
  if (compat.length) {
    const bytes = before.get(CONFIG_KEY);
    if (!bytes) throw new Refusal('Steam’s settings file could not be found.');
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Refusal('Steam’s settings file has unexpected characters, so Loadkit will not edit it.');
    try {
      config = compat.reduce(compatText, text);
    } catch (e) {
      throw e instanceof Refusal ? e : new Refusal(e instanceof Error ? e.message : 'Steam’s settings could not be changed.');
    }
  }
  const users: Staged['users'] = [];
  if (plan.changes.some((c) => c.kind !== 'compat')) {
    if (!ids.length) throw new Refusal('Loadkit could not find a Steam account to add this to.');
    for (const id of ids) {
      const bytes = before.get(`shortcuts:${id}`);
      let obj: ShortcutsObject;
      try {
        obj = bytes ? parse(bytes) : emptyShortcuts();
      } catch {
        throw new Refusal(`Steam account ${id}’s shortcuts file is damaged, so Loadkit will not change it.`);
      }
      if (!isValid(obj)) throw new Refusal(`Steam account ${id}’s shortcuts file is damaged, so Loadkit will not change it.`);
      for (const c of plan.changes) {
        if (c.kind !== 'shortcut-add' || findByName(obj, c.entry.AppName) === -1) continue;
        // The very tile is already there: not added again. Anything else under that name is somebody's own tile, which stays.
        throw new Refusal(findByName(obj, c.entry.AppName, tileOf(c.entry)) !== -1
          ? `${c.entry.AppName} is already in Steam account ${id}’s shortcuts, so Loadkit will not add it again.`
          : tileNameClashCopy(c.entry.AppName));
      }
      users.push({ id, key: `shortcuts:${id}`, obj });
    }
  }
  return { keys, before, config, users };
}

/** Copies config.vdf and every account's shortcuts.vdf aside, manifest last so a half-made backup is never trusted. */
async function backup(plan: Plan, staged: Staged, ctx: ClosedChangeContext): Promise<void> {
  const fs = fsOf(ctx), dir = backupDir(ctx, plan.id);
  if (await fs.read(join(dir, 'manifest.json'))) return; // an earlier apply of this same change already saved the originals; keep those
  for (const key of staged.keys) {
    const bytes = staged.before.get(key);
    if (bytes) await fs.write(join(dir, backupName(key)), bytes);
  }
  const files = staged.keys.map((key) => ({ key, existed: !!staged.before.get(key) }));
  await fs.write(join(dir, 'manifest.json'), Buffer.from(JSON.stringify({ version: 1, files })));
}

async function shortcutBytes(plan: Plan, user: Staged['users'][number], ctx: ClosedChangeContext): Promise<Buffer | null> {
  const gridDir = join(plan.root, 'userdata', user.id, 'config/grid');
  let obj = user.obj;
  for (const change of plan.changes) {
    if (change.kind === 'shortcut-add') {
      const gid = gridAppId(change.entry.Exe, change.entry.AppName);
      let entry = change.entry;
      if (ctx.art && Object.keys(change.artwork).length) {
        await pushArtwork(gridDir, gid, change.artwork, ctx.art);
        const icon = iconGridPath(gridDir, gid);
        if (strCI(entry, 'icon').trim() === '' && ctx.art.exists(icon)) entry = { ...entry, icon };
      }
      obj = addEntry(obj, entry);
    } else if (change.kind === 'shortcut-remove') {
      const index = findByName(obj, change.appName, change);
      if (index === -1) continue;
      if (ctx.art) {
        const { Exe } = obj.shortcuts[index];
        removeArtwork(gridDir, gridAppId(Exe, change.appName), bigPictureAppId(Exe, change.appName), ctx.art);
      }
      obj = removeEntry(obj, change.appName, change);
    }
  }
  return obj === user.obj ? null : serialize(obj);
}

/** Backs up, then changes the files. Throws Refusal before touching anything when the change is unsafe. */
export async function applyAll(plan: Plan, ctx: ClosedChangeContext): Promise<void> {
  const fs = fsOf(ctx);
  const staged = await stage(plan, ctx);
  await backup(plan, staged, ctx);
  if (staged.config !== null && staged.config !== staged.before.get(CONFIG_KEY)?.toString('utf8'))
    await fs.write(keyPath(plan.root, CONFIG_KEY), Buffer.from(staged.config, 'utf8'));
  for (const user of staged.users) {
    const bytes = await shortcutBytes(plan, user, ctx);
    if (bytes) await fs.write(keyPath(plan.root, user.key), bytes);
  }
}

/** Re-reads the files and says what did not stick, or null when every change did. */
export async function problemWith(plan: Plan, ctx: ClosedChangeContext): Promise<string | null> {
  const fs = fsOf(ctx);
  try {
    const compat = plan.changes.filter((c): c is Extract<SteamChange, { kind: 'compat' }> => c.kind === 'compat');
    if (compat.length) {
      const text = (await fs.read(keyPath(plan.root, CONFIG_KEY)))?.toString('utf8');
      if (text === undefined) return 'config.vdf is gone';
      const now = currentTool(text);
      for (const c of compat) if (now !== (c.tool?.name ?? null)) return 'the compatibility tool did not stick';
    }
    if (plan.changes.some((c) => c.kind !== 'compat')) {
      for (const id of (await fs.list(join(plan.root, 'userdata'))).filter((i) => /^[1-9][0-9]*$/.test(i))) {
        const bytes = await fs.read(keyPath(plan.root, `shortcuts:${id}`));
        const obj = bytes ? parse(bytes) : emptyShortcuts();
        if (!isValid(obj)) return `account ${id}'s shortcuts file is damaged`;
        for (const c of plan.changes) {
          if (c.kind === 'shortcut-add' && findByName(obj, c.entry.AppName, tileOf(c.entry)) === -1) return `${c.entry.AppName} is missing`;
          if (c.kind === 'shortcut-remove' && findByName(obj, c.appName, c) !== -1) return `${c.appName} is still there`;
        }
      }
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'the files could not be read';
  }
}

/** Puts back exactly what backup() saved. False when there was no backup (nothing had been touched). */
export async function restoreAll(plan: Plan, ctx: ClosedChangeContext): Promise<boolean> {
  const fs = fsOf(ctx), dir = backupDir(ctx, plan.id);
  const raw = await fs.read(join(dir, 'manifest.json'));
  if (!raw) return false;
  for (const { key, existed } of manifestSchema.parse(JSON.parse(raw.toString('utf8'))).files) {
    if (key !== CONFIG_KEY && !/^shortcuts:[1-9][0-9]*$/.test(key)) throw new Error('Backup manifest names an unknown file');
    const path = keyPath(plan.root, key);
    const saved = existed ? await fs.read(join(dir, backupName(key))) : null;
    if (existed && !saved) throw new Error(`Backup of ${key} is missing`);
    if (saved) await fs.write(path, saved);
    else await fs.remove(path);
  }
  return true;
}

export function copyFor(outcome: Outcome, backups: string, reason?: string): SteamChangeResult {
  if (outcome === 'ok') return { ok: true };
  return { ok: false, reason: { failed: STEAM_CHANGE_COPY.failure, unrestored: STEAM_CHANGE_COPY.unrestored(backups), 'steam-wont-close': STEAM_CHANGE_COPY.stuck, refused: reason ?? STEAM_CHANGE_COPY.failure }[outcome] };
}

export async function loadPlan(file: string, ctx: ClosedChangeContext): Promise<Plan> {
  if (!ctx.steamRoot) throw new Error('Steam could not be found.');
  if (dirname(resolve(file)) !== resolve(changesDir(ctx)) || !/^[0-9a-f-]{36}\.json$/.test(basename(file))) throw new Error('Not a Loadkit Steam change file');
  const raw = await fsOf(ctx).read(file);
  if (!raw) throw new Error('The Steam change file is missing');
  const parsed = changeFileSchema.parse(JSON.parse(raw.toString('utf8')));
  if (basename(file) !== `${parsed.id}.json`) throw new Error('The Steam change file does not match its name');
  if (parsed.steamRoot !== ctx.steamRoot) throw new Error('The Steam change file names a different Steam folder');
  return { id: parsed.id, root: parsed.steamRoot, changes: parsed.changes.map(revive) };
}

// ---- Result, and the entry point the helper calls ----

/** The outcome left by the last helper run, if it has not been shown yet (a failure wins over a success). */
export async function readSteamChangeResult(ctx: ClosedChangeContext): Promise<SteamChangeResult | null> {
  const fs = fsOf(ctx);
  let found: SteamChangeResult | null = null;
  for (const name of (await fs.list(changesDir(ctx))).filter((n) => n.endsWith('.result.json')).sort()) {
    try {
      const raw = await fs.read(join(changesDir(ctx), name));
      const result = raw ? resultSchema.parse(JSON.parse(raw.toString('utf8'))) : null;
      if (result && (!found || !result.ok)) found = result.ok ? { ok: true } : { ok: false, reason: result.reason };
    } catch { /* an unreadable result says nothing */ }
  }
  return found;
}
/** Forget results once they have been shown. */
export async function dismissSteamChangeResult(ctx: ClosedChangeContext): Promise<void> {
  const fs = fsOf(ctx);
  for (const name of (await fs.list(changesDir(ctx))).filter((n) => n.endsWith('.result.json'))) await fs.remove(join(changesDir(ctx), name));
}

export type SteamChangesInvocation = { mode: 'run'; file: string; pid: number } | { mode: 'invalid' };
/** The resident process's command line (`--steam-changes=run <change-file> <loadkit-pid>`), or null for a normal start. */
export function parseSteamChangesArgv(argv: string[]): SteamChangesInvocation | null {
  const at = argv.findIndex((a) => a.startsWith('--steam-changes='));
  if (at === -1) return null;
  const file = argv[at + 1], pid = Number(argv[at + 2]);
  return argv[at] === '--steam-changes=run' && file && Number.isInteger(pid) && pid > 0 ? { mode: 'run', file, pid } : { mode: 'invalid' };
}

/** Leaves the outcome for the next Loadkit to show, and forgets the change file. */
export async function writeOutcome(ctx: ClosedChangeContext, plan: Plan, outcome: Outcome, reason?: string): Promise<void> {
  await fsOf(ctx).write(resultFile(ctx, plan.id), Buffer.from(JSON.stringify(copyFor(outcome, backupDir(ctx, plan.id), reason))));
}
