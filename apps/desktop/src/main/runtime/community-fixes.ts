import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** A game the community's Proton fixes know. */
export interface CommunityFix {
  /** What umu takes as GAMEID. Proton picks its own fixes and per-game settings by it. */
  umuId: string;
  /** This Proton build carries a fix script for the game on this store. Without one, only Proton's built-in per-game settings apply. */
  hasFix: boolean;
}

export const GENERIC_UMU_ID = 'umu-default';
const MAX_DATABASE_BYTES = 4 * 1024 * 1024;
const UMU_ID = /^umu-[A-Za-z0-9_-]{1,64}$/;
export const umuStore = (store: 'gog' | 'epic' | undefined) => store === 'epic' ? 'egs' : 'gog';

/** One CSV record: quoted fields may hold commas and doubled quotes. */
function fields(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) out.push(match[1] !== undefined ? match[1].replaceAll('""', '"') : match[2] ?? '');
  return out;
}

/** TITLE,STORE,CODENAME,UMU_ID,... */
export function findUmuId(csv: string, store: 'egs' | 'gog', gameId: string): string | undefined {
  const wanted = gameId.toLowerCase();
  for (const line of csv.split(/\r?\n/)) {
    const [, rowStore, codename, umuId] = fields(line);
    if (rowStore === store && codename?.toLowerCase() === wanted && umuId && UMU_ID.test(umuId) && umuId !== GENERIC_UMU_ID) return umuId;
  }
  return undefined;
}

/**
 * Looks a game up in the umu database that ships inside the selected Proton build, next to the fixes it points at. That keeps
 * the two in step, works offline and sends no game ids anywhere. Never throws: no answer means the generic id, as for an unknown game.
 */
export async function findCommunityFix(protonRoot: string, store: 'gog' | 'epic' | undefined, gameId: string): Promise<CommunityFix | undefined> {
  try {
    const root = join(protonRoot, 'protonfixes'), database = join(root, 'umu-database.csv');
    const file = await lstat(database);
    if (!file.isFile() || file.size > MAX_DATABASE_BYTES) return undefined;
    const name = umuStore(store), umuId = findUmuId(await readFile(database, 'utf8'), name, gameId);
    if (!umuId) return undefined;
    // Many fixes are links to the Steam version's script, so follow them.
    const hasFix = await stat(join(root, `gamefixes-${name}`, `${umuId}.py`)).then(found => found.isFile(), () => false);
    return { umuId, hasFix };
  } catch { return undefined; }
}
