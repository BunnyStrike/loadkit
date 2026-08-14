/**
 * Minecraft/Prism wire types, shared by main, preload and the renderer.
 *
 * These live in `src/shared` rather than beside their logic in `src/main/minecraft/` for the same
 * reason `src/shared/flags.ts` does: `LoadkitApi` (shared/types.ts) is compiled by BOTH programs,
 * and the renderer's tsconfig includes only `src/renderer` and `src/shared`. A type reachable
 * only through `src/main` cannot appear in the API surface the renderer consumes.
 *
 * The modules that own the corresponding logic re-export these, so every existing
 * `import type { Tile } from './launch'` keeps working and there is still exactly one
 * declaration of each type.
 */

export type TileTarget =
  | { kind: 'instance' }
  | { kind: 'world'; world: string }
  | { kind: 'server'; address: string };

/** A pinned entry: an instance, one of its worlds, or a server it can join directly. */
export interface Tile {
  instanceId: string;
  name: string;
  target: TileTarget;
}

/** One Prism instance as the hub needs it.
 *
 *  `id` is the DIRECTORY name, not the display name, for two reasons: it is what Prism's
 *  `--launch` takes, and it is the only unique thing here. Both instances on the operator's
 *  Steam Machine carry `name=26.2` while their directories are `26.2` and `26.2(1)` — Prism's
 *  auto-suffix for a duplicate name. Anything that identifies an instance by `name` will
 *  conflate them, so a UI listing instances must disambiguate rather than trust the name. */
export interface PrismInstance {
  id: string;
  name: string;
  iconKey?: string;
  worlds: string[];
}

/** A pin plus whether it still points at something real. Never a filtered list — see
 *  `reconcileTiles`. */
export interface ReconciledTile {
  tile: Tile;
  stale: false | 'instance-missing' | 'world-missing';
}

/** Everything the hub screen needs in one read.
 *
 *  `status` is deliberately four values rather than a boolean: each one has a DIFFERENT fix, and
 *  a screen that collapses them tells the operator to do the wrong thing. Install Prism, launch
 *  Prism once, fix a permission — these are not interchangeable. */
export interface MinecraftState {
  status: 'ok' | 'prism-not-installed' | 'never-launched' | 'unreadable';
  instances: PrismInstance[];
  tiles: ReconciledTile[];
  canPinToSteam: boolean;
  message?: string;
}
