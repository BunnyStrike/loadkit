import type { StoreOwnership } from '@shared/types';

export function hasSavedOwnership(owned?: StoreOwnership): boolean {
  return !!owned && (owned.source === 'cloud' || owned.source === 'cache' || owned.source === 'unavailable' || owned.status === 'unavailable' || owned.status === 'error' || owned.status === 'expired');
}

export function ownershipCheckedAt(owned: StoreOwnership): string {
  return owned.lastSyncedAt ? new Date(owned.lastSyncedAt).toLocaleString() : 'Unknown';
}
