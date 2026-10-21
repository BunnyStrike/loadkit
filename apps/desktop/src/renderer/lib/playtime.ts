import type { StoreOwnership } from '@shared/types';

/** Steam's lifetime playtime for a tile or header: "45 min" under an hour, else whole hours ("41 h").
 *  Nothing when unknown, zero, negative or not a number, so a tile never says "0 h". */
export function formatPlaytime(minutes?: number): string | undefined {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  if (minutes < 60) return `${Math.floor(minutes) || 1} min`;
  return `${Math.floor(minutes / 60)} h`;
}

/** Steam is the only store that reports playtime; GOG/Epic rows have none, so they show nothing. */
export function ownedPlaytime(owned?: StoreOwnership): string | undefined {
  if (!owned || (owned.store ?? 'steam') !== 'steam') return undefined;
  return formatPlaytime((owned as { playtimeMinutes?: number }).playtimeMinutes);
}
