export type ModId = 'they-hunger';
export interface ModFile {
  path: string;
  size: number;
  sha256: string;
}
export interface ModRelease {
  modId: ModId;
  releaseId: string;
  recipeId: string;
  archive: { format: '7z'; bytes: number; sha256: string };
  sourceUrl: string;
  root: 'Hunger';
  content: { os: 'windows'; arch: 'x86' };
}
export interface ModView {
  installationId: string;
  modId: ModId;
  title: string;
  location?: string;
  status: 'absent' | 'external' | 'installed' | 'conflict' | 'recovery-needed' | 'unsupported';
  reason?: string;
  canImport: boolean;
  canLaunch: boolean;
  canRemove: boolean;
  canRecover: boolean;
}
export type ModOperation = 'install' | 'update' | 'remove';
export interface ModPreview {
  token: string;
  add: number;
  replace: number;
  remove: number;
  requiredBytes: number;
  paths: string[];
  conflicts: { path: string; reason: string }[];
}
export interface ModTransactionResult {
  ok: boolean;
  state: 'installed' | 'removed' | 'conflict' | 'recovery-needed';
  reason?: string;
  conflicts?: { path: string; reason: string }[];
}
export interface ModsApi {
  list(gameKey: string): Promise<ModView[]>;
  chooseSteamRoot(): Promise<boolean>;
  cancel(token: string): Promise<void>;
  recover(installationId: string, modId: ModId): Promise<ModTransactionResult>;
  prepare(installationId: string, modId: ModId, operation: ModOperation): Promise<ModPreview | null>;
  commit(token: string): Promise<ModTransactionResult>;
  launch(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  openSource(modId: ModId): Promise<void>;
}
