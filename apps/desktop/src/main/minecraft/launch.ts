import type { PrismRunner } from './paths';

export const PRISM_FLATPAK_ID = 'org.prismlauncher.PrismLauncher';

export type TileTarget =
  | { kind: 'instance' }
  | { kind: 'world'; world: string }
  | { kind: 'server'; address: string };

export interface Tile {
  instanceId: string;
  name: string;
  target: TileTarget;
}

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
