/** Wire contract for the optional Steam account connection. Owned games do not imply a local install. */
export interface OwnedSteamGame {
  appId: string;
  name: string;
  /** Steam's own lifetime playtime, synced through the Rig account. Absent when never played or
   *  the Steam profile hides game details. */
  playtimeMinutes?: number;
  /** When Steam last saw it played (ISO), synced through the Rig account. Home's "Recently
   *  played" uses it on a device that has never launched the game. */
  lastPlayedAt?: string;
}
export interface SteamLibraryState {
  configured: boolean;
  connection: { steamId: string; generation: string; lastSyncedAt: string | null; status: 'never' | 'ready' | 'unavailable' | 'error' } | null;
  games: OwnedSteamGame[];
  message?: string;
  source?: 'live' | 'cache' | 'unavailable';
}
export interface SteamLinkStart { id: string; url: string; expiresAt: string }
export interface SteamLinkStatus { id: string; status: 'pending' | 'verified' | 'expired' | 'cancelled'; steamId?: string; expiresAt: string }
export interface SteamAccountApi {
  getLibrary(): Promise<SteamLibraryState>;
  startLink(openBrowser: boolean): Promise<SteamLinkStart>;
  getLink(id: string): Promise<SteamLinkStatus>;
  confirmLink(id: string, replace: boolean): Promise<SteamLibraryState>;
  cancelLink(id: string): Promise<void>;
  refresh(): Promise<SteamLibraryState>;
  disconnect(): Promise<void>;
  install(appId: string): Promise<{ ok: boolean; reason?: string }>;
}
