export type SyncStore = 'steam' | 'gog' | 'epic';
export type SyncSettings = Record<SyncStore, boolean>;
export interface AccountSyncApi {
  get(): Promise<SyncSettings>;
  set(store: SyncStore, enabled: boolean): Promise<SyncSettings>;
}
