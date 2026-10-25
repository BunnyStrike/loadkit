import type { GameLibraryEntry } from '@shared/types';
import { libraryIdentity } from '@shared/types';
import type { StatusTone } from '@novalite/rig-ui';
import { CATALOG_UNAVAILABLE_COPY } from '@shared/mods';

/** Said wherever a mod cannot run on this device (only SteamOS runs mods today). */
export const NOT_AVAILABLE_HERE = 'Not available on this device yet';

/** The badge on every mod tile. Half-Life is the only base game today. */
export const MOD_BADGE = 'Mod · Half-Life';

export const isModEntry = (entry: GameLibraryEntry): boolean => libraryIdentity(entry).store === 'mod';

/** The one chip a mod's tile shows, and whether "Install on this device" is offered. Only SteamOS runs mods (`os` is the platform's). */
export function modTileState(entry: GameLibraryEntry, os: string): { tone: StatusTone; label: string; canInstall: boolean } {
  if (entry.installed) return { tone: 'success', label: 'Installed', canInstall: false };
  if (os !== 'linux') return { tone: 'neutral', label: NOT_AVAILABLE_HERE, canInstall: false };
  if (entry.mod && !entry.mod.halfLifeInstalled) return { tone: 'warn', label: 'Needs Half-Life', canInstall: false };
  if (entry.mod?.catalogState === 'unavailable') return { tone: 'neutral', label: CATALOG_UNAVAILABLE_COPY, canInstall: false };
  if (entry.mod && entry.mod.catalogState !== 'listed') return { tone: 'neutral', label: 'No longer in the catalog', canInstall: false };
  return { tone: 'neutral', label: 'In your library · not on this device', canInstall: true };
}
