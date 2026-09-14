/** Renderer-safe GOG contract. Tokens and authorization codes never cross this boundary. */
export interface OwnedGogGame { appId: string; name: string }
export interface GogLibraryState {
  available: boolean;
  connection: { userId: string; username: string; lastSyncedAt: string | null; status: 'ready' | 'never' | 'error' | 'expired' } | null;
  games: OwnedGogGame[];
  source: 'live' | 'cache' | 'cloud' | 'unavailable';
  accountSync?: 'saved' | 'local' | 'offline';
  authorizedOnDevice?: boolean;
  canSaveToAccount?: boolean;
}
export interface GogLinkState { id: string; userId: string; username: string; expiresAt: string }
export interface GogLocalApi {
  getLibrary(): Promise<GogLibraryState>;
  connect(): Promise<GogLinkState>;
  confirm(id: string, replace: boolean): Promise<GogLibraryState>;
  cancel(): Promise<void>;
  refresh(): Promise<GogLibraryState>;
  disconnect(): Promise<void>;
}

export interface GogAccountApi extends GogLocalApi {
  save(): Promise<GogLibraryState>;
  disconnectEverywhere(): Promise<void>;
}
