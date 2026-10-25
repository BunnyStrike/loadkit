import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { regularBytes, syncDirectory } from '../apply/mod-files';
import { STEAM_CHANGE_COPY, type SteamChangeResult } from '../../shared/mods';
import { currentTool, steamClientRunning, withProtonSelection, withoutProtonSelection } from '../mods/steam-setup';
import { bigPictureAppId, gridAppId } from './appid';
import { iconGridPath, pushArtwork, removeArtwork, type ArtMap, type ArtworkDeps } from './artwork';
import { RELAUNCH_MAX_WAIT_S, RELAUNCH_SETTLE_S, envSetenvArgs, steamRunGameUrl, type RelaunchChild } from './relaunch';
import { addEntry, emptyShortcuts, findByName, isValid, parse, removeEntry, serialize, strCI, type ShortcutEntry, type ShortcutsObject } from './vdf';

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
const changeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('compat'), appId: z.string().regex(/^[1-9][0-9]{0,9}$/), tool: z.object({ name: z.string().regex(/^[a-z0-9_]{1,64}$/) }).strict().nullable() }).strict(),
  z.object({
    kind: z.literal('shortcut-add'),
    entry: z.object({ AppName: z.string().min(1).max(256), Exe: z.string().min(1).max(4096), LaunchOptions: z.string().max(8192) }).catchall(ENTRY_VALUE),
    artwork: z.record(z.string(), z.object({ url: z.string().optional(), ref: z.string().optional(), source: z.string().optional(), anchor: z.string().optional(), motionUrl: z.string().optional() }).strict()),
  }).strict(),
  z.object({ kind: z.literal('shortcut-remove'), appName: z.string().min(1).max(256) }).strict(),
]);
const changeFileSchema = z.object({ version: z.literal(1), id: z.string().uuid(), steamRoot: z.string().min(1), changes: z.array(changeSchema).min(1).max(32) }).strict();
const resultSchema = z.object({ ok: z.boolean(), reason: z.string().optional() }).strict();
const manifestSchema = z.object({ version: z.literal(1), files: z.array(z.object({ key: z.string(), existed: z.boolean() }).strict()) }).strict();

export type SteamChange =
  | { kind: 'compat'; appId: string; tool: { name: string } | null }
  | { kind: 'shortcut-add'; entry: ShortcutEntry; artwork: ArtMap }
  | { kind: 'shortcut-remove'; appName: string };
export type QueueResult = { ok: true; restarting: boolean } | { ok: false; reason: string };
export type Outcome = 'ok' | 'failed' | 'unrestored' | 'steam-wont-close';

/** The change was unsafe or unsupported before anything was touched; its message is plain words for the person. */
export class Refusal extends Error {}
class SteamRunningError extends Error {}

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
  fs?: ChangeFs;
  running?: () => Promise<boolean>;
  /** Fetches and writes grid artwork for shortcut-add, deletes it for shortcut-remove. */
  art?: ArtworkDeps;
  newId?: () => string;
}
const fsOf = (c: ClosedChangeContext) => c.fs ?? nodeFs;
const isRunning = (c: ClosedChangeContext) => (c.running ?? steamClientRunning)();
const changesDir = (c: ClosedChangeContext) => join(c.userData, 'steam-changes');
const backupDir = (c: ClosedChangeContext, id: string) => join(changesDir(c), `${id}.backup`);
const resultFile = (c: ClosedChangeContext, id: string) => join(changesDir(c), `${id}.result.json`);

interface Plan { id: string; root: string; changes: SteamChange[] }
const CONFIG_KEY = 'config';
const keyPath = (root: string, key: string) =>
  key === CONFIG_KEY ? join(root, 'config/config.vdf') : join(root, 'userdata', key.slice('shortcuts:'.length), 'config/shortcuts.vdf');
const backupName = (key: string) => (key === CONFIG_KEY ? 'config.vdf' : `shortcuts-${key.slice('shortcuts:'.length)}.vdf`);

function revive(change: z.infer<typeof changeSchema>): SteamChange {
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
async function stage(plan: Plan, ctx: ClosedChangeContext): Promise<Staged> {
  const fs = fsOf(ctx);
  if (plan.root.includes('/.var/app/')) throw new Refusal('Flatpak Steam is not supported for this yet.');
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
      const index = findByName(obj, change.appName);
      if (index === -1) continue;
      if (ctx.art) {
        const { Exe } = obj.shortcuts[index];
        removeArtwork(gridDir, gridAppId(Exe, change.appName), bigPictureAppId(Exe, change.appName), ctx.art);
      }
      obj = removeEntry(obj, change.appName);
    }
  }
  return obj === user.obj ? null : serialize(obj);
}

/** Backs up, then changes the files. Throws Refusal before touching anything when the change is unsafe. */
async function applyAll(plan: Plan, ctx: ClosedChangeContext): Promise<void> {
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
async function problemWith(plan: Plan, ctx: ClosedChangeContext): Promise<string | null> {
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
          if (c.kind === 'shortcut-add' && findByName(obj, c.entry.AppName) === -1) return `${c.entry.AppName} is missing`;
          if (c.kind === 'shortcut-remove' && findByName(obj, c.appName) !== -1) return `${c.appName} is still there`;
        }
      }
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'the files could not be read';
  }
}

/** Puts back exactly what backup() saved. False when there was no backup (nothing had been touched). */
async function restoreAll(plan: Plan, ctx: ClosedChangeContext): Promise<boolean> {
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

function copyFor(outcome: Outcome): SteamChangeResult {
  const reason = { ok: undefined, failed: STEAM_CHANGE_COPY.failure, unrestored: STEAM_CHANGE_COPY.unrestored, 'steam-wont-close': STEAM_CHANGE_COPY.stuck }[outcome];
  return reason ? { ok: false, reason } : { ok: true };
}

async function loadPlan(file: string, ctx: ClosedChangeContext): Promise<Plan> {
  if (!ctx.steamRoot) throw new Error('Steam could not be found.');
  if (dirname(resolve(file)) !== resolve(changesDir(ctx)) || !/^[0-9a-f-]{36}\.json$/.test(basename(file))) throw new Error('Not a Loadkit Steam change file');
  const raw = await fsOf(ctx).read(file);
  if (!raw) throw new Error('The Steam change file is missing');
  const parsed = changeFileSchema.parse(JSON.parse(raw.toString('utf8')));
  if (basename(file) !== `${parsed.id}.json`) throw new Error('The Steam change file does not match its name');
  if (parsed.steamRoot !== ctx.steamRoot) throw new Error('The Steam change file names a different Steam folder');
  return { id: parsed.id, root: parsed.steamRoot, changes: parsed.changes.map(revive) };
}

/** Steam closed: backup, apply, verify, restore on failure, right now. */
async function changeNow(changes: SteamChange[], ctx: ClosedChangeContext): Promise<QueueResult> {
  const plan: Plan = { id: (ctx.newId ?? randomUUID)(), root: ctx.steamRoot!, changes };
  let problem: string | null;
  try {
    await applyAll(plan, ctx);
    problem = await problemWith(plan, ctx);
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    problem = e instanceof Error ? e.message : 'unknown error';
  }
  if (!problem) return { ok: true, restarting: false };
  try {
    await restoreAll(plan, ctx);
  } catch {
    return { ok: false, reason: STEAM_CHANGE_COPY.unrestored };
  }
  return { ok: false, reason: STEAM_CHANGE_COPY.failure };
}

// ---- The helper: runs after Loadkit has been asked to restart Steam ----

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export interface HelperParams {
  pid: number;
  /** `pgrep -x` name of Loadkit's own process. */
  processName: string;
  appImage: string;
  changeFile: string;
  steamBin: string;
  steamProcess: string;
  /** steam://rungameid/… when Steam launched Loadkit; null to start the AppImage directly. */
  relaunchUrl: string | null;
  /** `--setenv=K=V` entries so units the helper starts can reach Steam (see relaunch.ts). */
  setenvArgs: string[];
  unitSuffix: string;
  maxWaitSeconds?: number;
  settleSeconds?: number;
  shutdownWaitSeconds?: number;
  startWaitSeconds?: number;
  verifySettleSeconds?: number;
  /** How long to wait for Steam to be up before asking it to start Loadkit. */
  relaunchWaitSeconds?: number;
}
/** The shell program the helper unit runs. Pure. Order: wait for Loadkit to exit, close Steam, apply, make sure Steam is
 *  back, verify; on failure close Steam again, restore, start Steam; then write the result and relaunch Loadkit. */
export function steamChangesScript(p: HelperParams): string {
  const n = (v: number | undefined, d: number) => Math.max(0, Math.floor(v ?? d));
  const clean = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '');
  const name = clean(p.processName), steam = clean(p.steamProcess), suffix = clean(p.unitSuffix) || 'x';
  const env = p.setenvArgs.map(shq).join(' ');
  return [
    `APP=${shq(p.appImage)}; FILE=${shq(p.changeFile)}; STEAM=${shq(p.steamBin)}`,
    `up() { pgrep -x ${steam} >/dev/null 2>&1; }`,
    `down() { ! up; }`,
    `alive() { kill -0 ${Math.floor(p.pid)} 2>/dev/null || pgrep -x ${name} >/dev/null 2>&1; }`,
    `wait_while() { n=0; while "$1" && [ "$n" -lt "$2" ]; do sleep 1; n=$((n+1)); done; }`,
    // A transient user unit outlives this one (a child of this unit would be killed with it); the detached shell is the fallback.
    `detach() { u=$1; shift; systemd-run --user --collect --quiet --unit="$u" ${env} "$@" 2>/dev/null || { setsid "$@" >/dev/null 2>&1 & }; }`,
    `stop_steam() { "$STEAM" -shutdown >/dev/null 2>&1; wait_while up ${n(p.shutdownWaitSeconds, 45)}; down; }`,
    `start_steam() { wait_while down ${n(p.startWaitSeconds, 60)}; up || detach loadkit-steam-start-${suffix} "$STEAM" -silent; }`,
    `finish() { "$APP" --steam-changes=finish "$FILE" "$1"; }`,
    p.relaunchUrl
      ? `relaunch() { wait_while down ${n(p.relaunchWaitSeconds, 30)}; exec "$STEAM" -ifrunning ${shq(p.relaunchUrl)}; }`
      : `relaunch() { detach loadkit-relaunch-${suffix} "$APP"; exit 0; }`,
    `wait_while alive ${Math.max(1, n(p.maxWaitSeconds, RELAUNCH_MAX_WAIT_S))}`,
    `if alive; then kill -KILL ${Math.floor(p.pid)} 2>/dev/null; pkill -KILL -x ${name} 2>/dev/null; sleep 2; fi`,
    `sleep ${n(p.settleSeconds, RELAUNCH_SETTLE_S)}`,
    `if ! stop_steam; then finish steam-wont-close; relaunch; fi`,
    `"$APP" --steam-changes=apply "$FILE"; rc=$?`,
    `if [ "$rc" -ne 0 ]; then "$APP" --steam-changes=restore "$FILE"; start_steam; if [ "$rc" -eq 3 ]; then finish steam-wont-close; else finish failed; fi; relaunch; fi`,
    `start_steam`,
    `sleep ${n(p.verifySettleSeconds, 15)}`,
    `if "$APP" --steam-changes=verify "$FILE"; then finish ok; relaunch; fi`,
    `if stop_steam && "$APP" --steam-changes=restore "$FILE"; then outcome=failed; else outcome=unrestored; fi`,
    `start_steam`,
    `finish "$outcome"`,
    `relaunch`,
  ].join('\n');
}

export interface QueueContext extends ClosedChangeContext {
  platform: NodeJS.Platform;
  /** $APPIMAGE: the stable path the helper starts again (and the tiles point at). */
  appImage: string | undefined;
  /** $SteamAppId: present when Steam launched Loadkit, so Steam should launch it again. */
  steamAppId: string | undefined;
  pid: number;
  env: Record<string, string | undefined>;
  findSteam?: () => string | null;
  spawn?: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function findSteamOnPath(env: Record<string, string | undefined>): string | null {
  for (const dir of [...(env.PATH ?? '').split(delimiter), '/usr/bin']) {
    if (!dir) continue;
    try {
      accessSync(join(dir, 'steam'), constants.X_OK);
      return join(dir, 'steam');
    } catch { /* not here */ }
  }
  return null;
}

/** Starts `child` and says whether it came up: it errored or exited non-zero (no), or ran on / exited 0 (yes). */
function came(child: RelaunchChild, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  return new Promise((done) => {
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0 || code === null));
    void sleep(4000).then(() => done(true));
  });
}

async function startHelper(script: string, setenvArgs: string[], ctx: QueueContext): Promise<boolean> {
  const spawn = ctx.spawn ?? ((f, a, o) => nodeSpawn(f, a, o));
  const sleep = ctx.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const opts = { detached: true as const, stdio: 'ignore' as const };
  const attempts: [string, string[]][] = [
    ['systemd-run', ['--user', '--collect', '--quiet', '--unit=loadkit-steam-changes', ...setenvArgs, '/bin/sh', '-c', script]],
    ['sh', ['-c', script]],
  ];
  for (const [file, args] of attempts) {
    try {
      const child = spawn(file, args, opts);
      const up = await came(child, sleep);
      child.unref();
      if (up) return true;
    } catch { /* try the next way of starting it */ }
  }
  return false;
}

/**
 * Makes the given changes to Steam's files. Steam closed: done in place (`restarting: false`). Steam running: queues them and
 * starts the helper that restarts Steam; the caller must then quit Loadkit (`restarting: true`) — the helper waits for it.
 * Nothing is written unless every precondition holds.
 */
export async function queueSteamChanges(changes: SteamChange[], ctx: QueueContext): Promise<QueueResult> {
  // Through JSON first: that is what the helper will read (a Date becomes its ISO text and is revived there).
  const wire = z.array(changeSchema).min(1).max(32).safeParse(JSON.parse(JSON.stringify(changes)));
  if (!wire.success) return { ok: false, reason: 'Loadkit was asked for an invalid Steam change.' };
  if (!ctx.steamRoot) return { ok: false, reason: 'Steam could not be found. Choose its folder.' };
  const clean = wire.data.map(revive);
  if (!(await isRunning(ctx))) return changeNow(clean, ctx);

  if (ctx.platform !== 'linux') return { ok: false, reason: 'Loadkit can only restart Steam for this on Linux. Close Steam and try again.' };
  const appImage = ctx.appImage?.trim();
  if (!appImage) return { ok: false, reason: 'Loadkit can only restart Steam for this when it runs as its AppImage. Close Steam and try again.' };
  if (/^Loadkit-\d+\.\d+\.\d+.*\.AppImage$/.test(basename(appImage)))
    return { ok: false, reason: 'Loadkit is running from a file named with its version, so it cannot start itself again after Steam restarts. Rename the file to Loadkit.AppImage, or close Steam and try again.' };
  const steamBin = (ctx.findSteam ?? (() => findSteamOnPath(ctx.env)))();
  if (!steamBin) return { ok: false, reason: 'Loadkit could not find the steam command, so it cannot restart Steam. Close Steam and try again.' };
  const plan: Plan = { id: (ctx.newId ?? randomUUID)(), root: ctx.steamRoot, changes: clean };
  try {
    await stage(plan, ctx); // refuse now, not after Steam has been restarted for nothing
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    return { ok: false, reason: 'Steam’s files could not be read.' };
  }

  const fs = fsOf(ctx), file = join(changesDir(ctx), `${plan.id}.json`);
  const setenvArgs = envSetenvArgs(ctx.env);
  const script = steamChangesScript({
    pid: ctx.pid, processName: 'Loadkit', appImage, changeFile: file, steamBin, steamProcess: 'steam',
    relaunchUrl: ctx.steamAppId ? steamRunGameUrl(ctx.steamAppId) : null, setenvArgs, unitSuffix: String((ctx.now ?? Date.now)()),
  });
  try {
    await fs.write(file, Buffer.from(JSON.stringify({ version: 1, id: plan.id, steamRoot: ctx.steamRoot, changes: wire.data })));
  } catch {
    return { ok: false, reason: 'Loadkit could not save the Steam change.' };
  }
  if (await startHelper(script, setenvArgs, ctx)) return { ok: true, restarting: true };
  await fs.remove(file).catch(() => undefined);
  return { ok: false, reason: 'Loadkit could not start the helper that restarts Steam. Close Steam and try again.' };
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

export type SteamChangesInvocation = { mode: 'apply' | 'verify' | 'restore'; file: string } | { mode: 'finish'; file: string; outcome: Outcome } | { mode: 'invalid' };
const OUTCOMES: readonly string[] = ['ok', 'failed', 'unrestored', 'steam-wont-close'];
/** The helper's command line (`--steam-changes=<mode> <change-file> [outcome]`), or null when this is a normal start. */
export function parseSteamChangesArgv(argv: string[]): SteamChangesInvocation | null {
  const at = argv.findIndex((a) => a.startsWith('--steam-changes='));
  if (at === -1) return null;
  const mode = argv[at].slice('--steam-changes='.length), file = argv[at + 1], outcome = argv[at + 2];
  if (!file) return { mode: 'invalid' };
  if (mode === 'apply' || mode === 'verify' || mode === 'restore') return { mode, file };
  if (mode === 'finish' && OUTCOMES.includes(outcome)) return { mode, file, outcome: outcome as Outcome };
  return { mode: 'invalid' };
}

/** Runs one helper step and returns the process exit code: 0 done, 3 Steam is running, 1 anything else. */
export async function runSteamChangesCli(inv: SteamChangesInvocation, ctx: ClosedChangeContext, log: (m: string) => void = () => undefined): Promise<number> {
  if (inv.mode === 'invalid') return log('[loadkit] steam-changes: unknown command'), 2;
  try {
    const plan = await loadPlan(inv.file, ctx);
    const writes = inv.mode === 'apply' || inv.mode === 'restore';
    if (writes && (await isRunning(ctx))) throw new SteamRunningError('Steam is running');
    if (inv.mode === 'apply') await applyAll(plan, ctx);
    else if (inv.mode === 'restore') await restoreAll(plan, ctx);
    else if (inv.mode === 'verify') {
      const problem = await problemWith(plan, ctx);
      if (problem) return log(`[loadkit] steam-changes: ${problem}`), 1;
    } else if (inv.mode === 'finish') {
      await fsOf(ctx).write(resultFile(ctx, plan.id), Buffer.from(JSON.stringify(copyFor(inv.outcome))));
      await fsOf(ctx).remove(inv.file);
    }
    return 0;
  } catch (e) {
    log(`[loadkit] steam-changes ${inv.mode}: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof SteamRunningError ? 3 : 1;
  }
}
