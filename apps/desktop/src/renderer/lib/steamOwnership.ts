import type { SteamOwnership } from '@shared/types';

export function hasSavedOwnership(owned?: SteamOwnership): boolean {
  return !!owned && (owned.source === 'cache' || owned.source === 'unavailable' || owned.status === 'unavailable' || owned.status === 'error');
}

export function ownershipCheckedAt(owned: SteamOwnership): string {
  return owned.lastSyncedAt ? new Date(owned.lastSyncedAt).toLocaleString() : 'Unknown';
}
