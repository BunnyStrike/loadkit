import { join } from 'node:path';
import type { Tile } from './launch';

/** Loadkit's own state, never Prism's directory — writing into another app's data is how you
 *  corrupt someone's instances on upgrade. Mirrors the `loadkit/<area>` userData convention
 *  already used for bench data (src/main/index.ts). */
export function pinsPath(userData: string): string {
  return join(userData, 'loadkit', 'minecraft', 'pins.json');
}

export function tileKey(tile: Tile): string {
  const t = tile.target;
  if (t.kind === 'world') return `${tile.instanceId}::world::${t.world}`;
  if (t.kind === 'server') return `${tile.instanceId}::server::${t.address}`;
  return `${tile.instanceId}::instance`;
}

export function loadPins(readText: (p: string) => string | null, path: string): Tile[] {
  const raw = readText(path);
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Tile[]) : [];
  } catch {
    // A corrupt file must not brick the hub; the player has no other way back in.
    console.error('[loadkit] minecraft pins unreadable, starting empty');
    return [];
  }
}

export function savePins(writeText: (p: string, s: string) => void, path: string, tiles: Tile[]): void {
  writeText(path, JSON.stringify(tiles, null, 2));
}

export function addPin(tiles: Tile[], tile: Tile): Tile[] {
  return tiles.some((t) => tileKey(t) === tileKey(tile)) ? tiles : [...tiles, tile];
}

export function removePin(tiles: Tile[], key: string): Tile[] {
  return tiles.filter((t) => tileKey(t) !== key);
}
