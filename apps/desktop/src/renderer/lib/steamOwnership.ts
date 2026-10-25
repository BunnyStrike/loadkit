import type { StoreOwnership } from '@shared/types';

/** Only a store account's ownership has a connection state; a mod in the library has none. */
export type SyncedOwnership = Extract<StoreOwnership, { store?: 'steam' } | { store: 'gog' | 'epic' }>;
export const isSyncedOwnership = (owned: StoreOwnership): owned is SyncedOwnership => owned.store !== 'mod';

export function hasSavedOwnership(owned?: StoreOwnership): boolean {
  return !!owned && isSyncedOwnership(owned) && (owned.source === 'cloud' || owned.source === 'cache' || owned.source === 'unavailable' || owned.status === 'unavailable' || owned.status === 'error' || owned.status === 'expired');
}

export function ownershipCheckedAt(owned: StoreOwnership): string {
  return isSyncedOwnership(owned) && owned.lastSyncedAt ? new Date(owned.lastSyncedAt).toLocaleString() : 'Unknown';
}
