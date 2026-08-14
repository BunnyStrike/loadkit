import { readInstances, type PrismInstance } from './instances';
import { prismCommand, type Tile } from './launch';
import { prismDataDir, prismInstancesDir, type PrismRunner } from './paths';
import { addPin, loadPins, pinsPath, removePin, savePins } from './pins';
import { reconcileTiles, type ReconciledTile } from './reconcile';

import type { MinecraftState } from '../../shared/minecraft';
export type { MinecraftState } from '../../shared/minecraft';

export interface MinecraftDeps {
  platform: NodeJS.Platform;
  home: string;
  userData: string;
  prismRunner: PrismRunner;
  prismInstalled: boolean;
  listDirs: (p: string) => string[];
  readText: (p: string) => string | null;
  writeText: (p: string, s: string) => void;
  exists: (p: string) => boolean;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
}

export function createMinecraftService(deps: MinecraftDeps) {
  // Linux only: steamLaunchSpec/launchExternal throw NotImplementedError elsewhere, so the
  // renderer must not offer "pin to Steam" on macOS or Windows.
  const canPinToSteam = deps.platform === 'linux';
  const pins = (): Tile[] => loadPins(deps.readText, pinsPath(deps.userData));

  function getState(): MinecraftState {
    if (!deps.prismInstalled) {
      return { status: 'prism-not-installed', instances: [], tiles: [], canPinToSteam };
    }
    const dataDir = prismDataDir(deps.platform, deps.home, deps.prismRunner);
    if (!deps.exists(dataDir)) {
      return {
        status: 'never-launched', instances: [], tiles: [], canPinToSteam,
        message: 'Prism is installed but has never been opened. Launch it once to create your first instance.',
      };
    }
    let instances: PrismInstance[];
    try {
      instances = readInstances(prismInstancesDir(dataDir), deps);
    } catch (err) {
      // A silent empty list is indistinguishable from "you have no instances", which sends the
      // operator hunting a Minecraft problem when the real one is a permission.
      return {
        status: 'unreadable', instances: [], tiles: [], canPinToSteam,
        message: `Could not read ${prismInstancesDir(dataDir)}: ${(err as Error).message}`,
      };
    }
    return { status: 'ok', instances, tiles: reconcileTiles(pins(), instances), canPinToSteam };
  }

  return {
    getState,
    pin(tile: Tile): MinecraftState {
      savePins(deps.writeText, pinsPath(deps.userData), addPin(pins(), tile));
      return getState();
    },
    unpin(key: string): MinecraftState {
      savePins(deps.writeText, pinsPath(deps.userData), removePin(pins(), key));
      return getState();
    },
    launch(tile: Tile): void {
      const { cmd, args } = prismCommand(deps.prismRunner, tile);
      deps.spawn(cmd, args, { detached: true, stdio: 'ignore' });
    },
  };
}
