import type { PrismInstance } from './instances';
import type { Tile } from './launch';

export type { ReconciledTile } from '../../shared/minecraft';
import type { ReconciledTile } from '../../shared/minecraft';

/** Returns EVERY tile, annotated — never a filtered list. A pin the player made must not
 *  vanish because a world was renamed; the hub shows it as stale and offers to unpin. */
export function reconcileTiles(tiles: Tile[], instances: PrismInstance[]): ReconciledTile[] {
  const byId = new Map(instances.map((i) => [i.id, i]));
  return tiles.map((tile) => {
    const inst = byId.get(tile.instanceId);
    if (!inst) return { tile, stale: 'instance-missing' as const };
    if (tile.target.kind === 'world' && !inst.worlds.includes(tile.target.world)) {
      return { tile, stale: 'world-missing' as const };
    }
    return { tile, stale: false as const };
  });
}
