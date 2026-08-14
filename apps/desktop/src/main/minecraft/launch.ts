import type { PrismRunner } from './paths';

export const PRISM_FLATPAK_ID = 'org.prismlauncher.PrismLauncher';

// Declared in src/shared/minecraft.ts so the renderer can see them; re-exported here so every
// existing `from './launch'` import keeps working and there is still one declaration.
import type { Tile } from '../../shared/minecraft';
export type { Tile, TileTarget } from '../../shared/minecraft';

/** The id is a directory name that becomes a CLI argument. Same guard posture as
 *  assertFlatpakId/assertWingetId: refuse flag-shaped, blank, whitespace-bearing and
 *  path-traversing values before anything is spawned. */
export function assertInstanceId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) throw new Error(`invalid instance id: ${id}`);
}

export function prismArgs(tile: Tile): string[] {
  assertInstanceId(tile.instanceId);
  const args = ['--launch', tile.instanceId];
  if (tile.target.kind === 'world') args.push('--world', tile.target.world);
  if (tile.target.kind === 'server') args.push('--server', tile.target.address);
  return args;
}

export function prismCommand(runner: PrismRunner, tile: Tile): { cmd: string; args: string[] } {
  const args = prismArgs(tile);
  if (runner === 'flatpak') return { cmd: 'flatpak', args: ['run', '--', PRISM_FLATPAK_ID, ...args] };
  if (runner === 'brew') return { cmd: 'prismlauncher', args };
  throw new Error(`no Prism launch command for runner ${runner}`);
}
