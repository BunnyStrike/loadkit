import { join } from 'node:path';
import { VERSIONED_APPIMAGE_TILE_COPY, tileNameClashCopy, type ModId, type ModRelease, type SteamTileResult } from '../../shared/mods';
import { isVersionedAppImage, nodeFs, type ChangeFs, type QueueResult, type SteamChange } from '../steam/closed-changes';
import type { ArtMap } from '../steam/artwork';
import { buildModTileEntry } from '../steam/shortcut';
import { isValid, parse, strCI, type ShortcutEntry, type ShortcutsObject } from '../steam/vdf';
import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';

/**
 * A mod's own Steam tile: a shortcut that runs Loadkit's stable AppImage with `--play-mod=<id>`. Adding and removing one
 * edits shortcuts.vdf, which only the Steam-closed flow does (steam/closed-changes-queue.ts), so everything here ends in
 * `queue`, and the same consent rule applies: with Steam running and no agreement, nothing happens.
 *
 * A tile is the mod's when its launch option is `--play-mod=<id>` AND its Exe is this Loadkit's stable path. Its name is
 * not evidence: a person may well have a tile called the same thing of their own, and it is never touched.
 */

export interface TileContext {
  platform: NodeJS.Platform;
  steamRoot: string | null;
  /** $APPIMAGE. Absent in a dev run, where there is no stable file to point a tile at. */
  appImage: string | undefined;
  fs?: ChangeFs;
  queue(changes: SteamChange[], allowRestart: boolean): Promise<QueueResult>;
  /** Local copies of the mod's artwork (tile-art.ts), fetched before any Steam change. May throw; the tile is then added without artwork. */
  artwork(release: ModRelease): Promise<ArtMap>;
}

const PLAY_MOD = /^--play-mod=(.+)$/;
const unquoted = (exe: string) => exe.trim().replace(/^"([\s\S]*)"$/, '$1');

/** Every Steam account's valid shortcuts. Empty where tiles do not apply or nothing can be read: an unreadable file is not evidence of anything. */
async function readAccounts(ctx: TileContext): Promise<ShortcutsObject[]> {
  const accounts: ShortcutsObject[] = [];
  if (ctx.platform !== 'linux' || !ctx.steamRoot || !ctx.appImage?.trim()) return accounts;
  const fs = ctx.fs ?? nodeFs;
  const ids = (await fs.list(join(ctx.steamRoot, 'userdata')).catch(() => [])).filter((id) => /^[1-9][0-9]*$/.test(id)).sort();
  for (const id of ids) {
    try {
      const bytes = await fs.read(join(ctx.steamRoot, 'userdata', id, 'config/shortcuts.vdf'));
      const obj = bytes ? parse(bytes) : null;
      if (obj && isValid(obj)) accounts.push(obj);
    } catch {
      /* an account whose shortcuts cannot be read says nothing */
    }
  }
  return accounts;
}
/** The mod this entry is the tile of: its launch option names the mod and its Exe is Loadkit's stable path. */
function tileOfMod(entry: ShortcutEntry, stable: string): ModId | undefined {
  const modId = PLAY_MOD.exec(strCI(entry, 'LaunchOptions'))?.[1];
  return modId && MOD_ID_PATTERN.test(modId) && unquoted(strCI(entry, 'Exe')) === stable ? modId : undefined;
}

/** Each mod that has a tile, with the names that tile has (it may differ between Steam accounts). */
export async function tilesPresent(ctx: TileContext): Promise<Map<ModId, string[]>> {
  const found = new Map<ModId, string[]>();
  const stable = ctx.appImage?.trim();
  if (!stable) return found;
  for (const obj of await readAccounts(ctx))
    for (const entry of obj.shortcuts) {
      const modId = tileOfMod(entry, stable);
      if (!modId) continue;
      const names = found.get(modId) ?? [];
      if (!names.includes(entry.AppName)) names.push(entry.AppName);
      found.set(modId, names);
    }
  return found;
}

const outcome = (result: QueueResult, note?: string): SteamTileResult => {
  if (result.ok) return { ok: true, restarting: result.restarting, ...(note ? { note } : {}) };
  if (result.needsRestart) return { needsRestart: true };
  return { ok: false, reason: result.reason };
};
const unsupported = (ctx: TileContext): string | null =>
  ctx.platform !== 'linux' ? 'Steam tiles for mods are only available on SteamOS.' : null;

/** The Steam changes that take a mod's tile away, for a caller that batches them with other changes. Empty when it has none. */
export async function removalChanges(modId: ModId, ctx: TileContext): Promise<SteamChange[]> {
  const exe = ctx.appImage?.trim();
  if (!exe) return []; // not running as the AppImage: no tile can be ours
  const names = (await tilesPresent(ctx)).get(modId) ?? [];
  return names.map((appName) => ({ kind: 'shortcut-remove', appName, launchOptions: `--play-mod=${modId}`, exe }));
}

export async function addModTile(release: ModRelease, ctx: TileContext, allowRestart: boolean): Promise<SteamTileResult> {
  const blocked = unsupported(ctx);
  if (blocked) return { ok: false, reason: blocked };
  const appImage = ctx.appImage?.trim();
  if (!appImage) return { ok: false, reason: 'Loadkit can only add a Steam tile when it runs as its AppImage.' };
  if (isVersionedAppImage(appImage)) return { ok: false, reason: VERSIONED_APPIMAGE_TILE_COPY };
  if (!ctx.steamRoot) return { ok: false, reason: 'Steam could not be found. Choose its folder.' };
  if ((await tilesPresent(ctx)).has(release.modId)) return { ok: true, restarting: false }; // already there: never remove and add again
  // A shortcut of the person's (or an old Loadkit one that points elsewhere) already has this name: it stays, and nothing is queued.
  for (const obj of await readAccounts(ctx))
    if (obj.shortcuts.some((e) => e.AppName === release.title && tileOfMod(e, appImage) !== release.modId)) return { ok: false, reason: tileNameClashCopy(release.title) };
  let artwork: ArtMap = {};
  try {
    artwork = await ctx.artwork(release);
  } catch {
    /* the tile is still worth adding */
  }
  const result = await ctx.queue([{ kind: 'shortcut-add', entry: buildModTileEntry(release, appImage), artwork }], allowRestart);
  return outcome(result, Object.keys(artwork).length ? undefined : 'Added without artwork.');
}

export async function removeModTile(modId: ModId, ctx: TileContext, allowRestart: boolean): Promise<SteamTileResult> {
  const blocked = unsupported(ctx);
  if (blocked) return { ok: false, reason: blocked };
  const changes = await removalChanges(modId, ctx);
  if (!changes.length) return { ok: true, restarting: false };
  return outcome(await ctx.queue(changes, allowRestart));
}
