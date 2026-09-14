import { readInstances, type PrismInstance } from './instances';
import { prismCommand, type Tile } from './launch';
import { prismDataDir, prismInstancesDir, type PrismRunner } from './paths';
import { addPin, loadPins, pinsPath, removePin, savePins, tileKey } from './pins';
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
  /** Called after a tile is pinned/unpinned, so the Steam shortcut follows the pin.
   *
   *  Deliberately callbacks rather than a Steam service handed in whole: building the shortcut
   *  needs the Prism AppEntry and `tileShortcutSpec`, which are main's business. Keeping them out
   *  here leaves this service testable with no catalog, no Steam install and no filesystem.
   *
   *  Optional, and skipped entirely unless `canPinToSteam` — writing shortcuts.vdf is Linux-only. */
  pinToSteam?: (tile: Tile) => void;
  unpinFromSteam?: (tile: Tile) => void;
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
      // The pin is persisted FIRST. If writing the Steam shortcut then fails, the user still has
      // their pin in Loadkit rather than a silent no-op — the reverse order would lose both.
      if (canPinToSteam) deps.pinToSteam?.(tile);
      return getState();
    },
    unpin(key: string): MinecraftState {
      // Resolve the tile BEFORE removing it: the Steam shortcut is keyed by the tile's display
      // name, which only the tile carries. A key alone cannot remove the shortcut.
      const going = pins().find((t) => tileKey(t) === key);
      savePins(deps.writeText, pinsPath(deps.userData), removePin(pins(), key));
      if (canPinToSteam && going) deps.unpinFromSteam?.(going);
      return getState();
    },
    launch(tile: Tile): void {
      const { cmd, args } = prismCommand(deps.prismRunner, tile);
      deps.spawn(cmd, args, { detached: true, stdio: 'ignore' });
    },
  };
}
