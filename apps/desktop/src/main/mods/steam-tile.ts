import { join } from 'node:path';
import { VERSIONED_APPIMAGE_TILE_COPY, type ModId, type ModRelease, type SteamTileResult } from '../../shared/mods';
import { isVersionedAppImage, nodeFs, type ChangeFs, type QueueResult, type SteamChange } from '../steam/closed-changes';
import type { ArtMap } from '../steam/artwork';
import { buildModTileEntry } from '../steam/shortcut';
import { isValid, parse, strCI } from '../steam/vdf';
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

/** Each mod that has a tile, with the names that tile has (it may differ between Steam accounts). Empty where tiles do not apply
 *  or shortcuts cannot be read: a file that cannot be read is not evidence of a tile. */
export async function tilesPresent(ctx: TileContext): Promise<Map<ModId, string[]>> {
  const found = new Map<ModId, string[]>();
  const stable = ctx.appImage?.trim();
  if (ctx.platform !== 'linux' || !ctx.steamRoot || !stable) return found;
  const fs = ctx.fs ?? nodeFs;
  const accounts = (await fs.list(join(ctx.steamRoot, 'userdata')).catch(() => [])).filter((id) => /^[1-9][0-9]*$/.test(id)).sort();
  for (const id of accounts) {
    try {
      const bytes = await fs.read(join(ctx.steamRoot, 'userdata', id, 'config/shortcuts.vdf'));
      if (!bytes) continue;
      const obj = parse(bytes);
      if (!isValid(obj)) continue;
      for (const entry of obj.shortcuts) {
        const modId = PLAY_MOD.exec(strCI(entry, 'LaunchOptions'))?.[1];
        if (!modId || !MOD_ID_PATTERN.test(modId) || unquoted(strCI(entry, 'Exe')) !== stable) continue;
        const names = found.get(modId) ?? [];
        if (!names.includes(entry.AppName)) names.push(entry.AppName);
        found.set(modId, names);
      }
    } catch {
      /* an account whose shortcuts cannot be read says nothing */
    }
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
  const names = (await tilesPresent(ctx)).get(modId) ?? [];
  return names.map((appName) => ({ kind: 'shortcut-remove', appName, launchOptions: `--play-mod=${modId}` }));
}

export async function addModTile(release: ModRelease, ctx: TileContext, allowRestart: boolean): Promise<SteamTileResult> {
  const blocked = unsupported(ctx);
  if (blocked) return { ok: false, reason: blocked };
  const appImage = ctx.appImage?.trim();
  if (!appImage) return { ok: false, reason: 'Loadkit can only add a Steam tile when it runs as its AppImage.' };
  if (isVersionedAppImage(appImage)) return { ok: false, reason: VERSIONED_APPIMAGE_TILE_COPY };
  if (!ctx.steamRoot) return { ok: false, reason: 'Steam could not be found. Choose its folder.' };
  if ((await tilesPresent(ctx)).has(release.modId)) return { ok: true, restarting: false }; // already there: never remove and add again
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
