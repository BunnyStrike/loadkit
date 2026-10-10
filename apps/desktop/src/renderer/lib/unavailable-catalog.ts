import type { GameCatalogStatus, GameLibraryEntry } from '@shared/types';
export function unavailableCatalogStatus(checking = false): GameCatalogStatus {
  return { mode: 'read-only', source: 'unavailable', automaticApply: false, snapshotVerified: false,
    version: null, issuedAt: null, expiresAt: null, policyFresh: false, freshnessReason: 'unavailable',
    refreshing: checking, lastCheckedAt: null, nextRefreshAt: null, errorCode: checking ? 'checking' : 'unavailable',
    error: checking ? 'Checking catalog guidance…' : 'Catalog guidance is unavailable. Your games and saved changes remain available.' };
}
export function isSignedCatalogRow(row: GameLibraryEntry): boolean { return !!(row.catalogStatus || row.game?.readOnlyCatalog); }
export function withoutCatalogGuidance(row: GameLibraryEntry, checking = false): GameLibraryEntry {
  if (!isSignedCatalogRow(row)) return row;
  const status = unavailableCatalogStatus(checking);
  return { ...row, catalogStatus: status, applicableRecipes: [], game: row.game ? {
    ...row.game, recipes: [], readOnlyCatalog: { ...status, gameId: row.game.readOnlyCatalog?.gameId ?? null, recipes: [] },
  } : null };
}
