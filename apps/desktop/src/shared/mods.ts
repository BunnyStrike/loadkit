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
  /** The publisher's own file URL. Loadkit downloads from here on the user's request; it never hosts these bytes. */
  downloadUrl: string;
  root: 'Hunger';
  content: { os: 'windows'; arch: 'x86' };
  /** Launch in a 4:3 mode derived from the screen (at most `maxHeight` tall). Old mods' 4:3 menu
   *  art is cropped when stretched to 16:9, and their HUD is unreadably small at 4K. */
  display?: { aspect: '4:3'; maxHeight: number };
  /** The release only plays with keyboard and mouse; shown to the user before they install. */
  input?: 'keyboard-mouse';
}
/** Steam settings a route needs before it can qualify. Loadkit fills them in when it safely can. */
export interface ModSetup {
  steps: { id: 'proton' | 'windows-files' | 'launch-options'; done: boolean; label: string }[];
  /** Loadkit can make the Proton selection itself (Steam is closed and nothing else is selected). */
  canConfigure: boolean;
  steamRunning: boolean;
  /** Why Loadkit cannot make the change itself, when that is not just Steam being open. */
  note?: string;
}
export interface ModView {
  installationId: string;
  modId: ModId;
  title: string;
  location?: string;
  status: 'absent' | 'external' | 'installed' | 'conflict' | 'recovery-needed' | 'unsupported';
  reason?: string;
  canImport: boolean;
  /** The release can be fetched from its publisher (and is verified against the pinned hash). */
  canDownload?: boolean;
  canLaunch: boolean;
  canRemove: boolean;
  canRecover: boolean;
  /** Present while the platform route is waiting on Steam settings. */
  setup?: ModSetup;
  input?: 'keyboard-mouse';
}
export type ModOperation = 'install' | 'update' | 'remove';
/** Where install/update bytes come from: the publisher's URL, or an archive the user picks. */
export type ModSource = 'download' | 'file';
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
  prepare(installationId: string, modId: ModId, operation: ModOperation, source?: ModSource): Promise<ModPreview | null>;
  commit(token: string): Promise<ModTransactionResult>;
  launch(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  openSource(modId: ModId): Promise<void>;
  /** Make the Steam setting changes a route needs, when that is safe (see ModSetup.canConfigure). */
  configureSteam(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  /** Stop a download started by prepare(…, 'download'). */
  cancelDownload(): Promise<void>;
}
