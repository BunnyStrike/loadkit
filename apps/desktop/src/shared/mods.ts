import type { ModReleaseV1 } from '@rig/catalog/mods-format';
/** A catalog mod id (`MOD_ID_PATTERN`). The set of mods is data, not code. */
export type ModId = string;
export interface ModFile {
  path: string;
  size: number;
  sha256: string;
}
/** What the engine needs from a signed catalog release (see `adaptModRelease`). */
export interface ModRelease {
  modId: ModId;
  releaseId: string;
  title: string;
  archive: { format: 'zip' | '7z'; bytes: number; sha256: string };
  sourceUrl: string;
  /** The publisher's own file URL. Loadkit downloads from here on the user's request; it never hosts these bytes. */
  downloadUrl: string;
  /** The mod's folder inside the Half-Life directory (one path segment). */
  root: string;
  content: { os: 'windows'; arch: 'x86' };
  launchArgs: string[];
  /** Launch in a mode of this shape derived from the screen (at most `maxHeight` tall). Old mods' 4:3 menu
   *  art is cropped when stretched to 16:9, and their HUD is unreadably small at 4K. */
  display?: { aspect: '4:3' | '16:10' | '16:9'; maxHeight: number; restoreAfterExit: boolean };
  /** The release only plays with this input; shown to the user before they install. */
  input?: 'gamepad' | 'keyboard-mouse';
  /** Files the game rewrites (config, saves). Relative to `root`; a trailing `/` names a folder. Update and remove keep them. */
  mutablePaths: string[];
  /** Archive entries Loadkit skips (relative to `root` or to the archive's top level). */
  ignore: string[];
  maxFiles: number;
  maxBytes: number;
  unpack: ModReleaseV1['unpack'];
  tested: ModReleaseV1['tested'];
  artwork: ModReleaseV1['artwork'];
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
  input?: 'gamepad' | 'keyboard-mouse';
  /** Only while Play is offered. `tested: false` still plays; `differs` names what is not what the release was tested on
   *  ('mod files' | 'Half-Life version' | 'Proton version'). It never blocks Play (`canLaunch` ignores it). */
  tested?: { tested: boolean; differs?: string[] };
  /** `withdrawn`: installed on this device but no longer in the signed catalog. It can still be played and removed. */
  catalogState: 'listed' | 'withdrawn';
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
/** `prepare` ends here, instead of in a preview, when the download itself cannot be trusted. Nothing was installed. */
export interface ModPrepareFailure {
  ok: false;
  state: 'conflict';
  reason: string;
}
/** Why the signed mods catalog is empty when it is not simply empty. `failing` is the fail-closed state that Settings can reset. */
export interface ModsCatalogStatus {
  failing: boolean;
  reason?: string;
  /** False when the catalog is unavailable for a reason a reset cannot fix (for example its trust is missing). */
  resettable?: boolean;
}
export interface ModsApi {
  list(gameKey: string): Promise<ModView[]>;
  chooseSteamRoot(): Promise<boolean>;
  cancel(token: string): Promise<void>;
  recover(installationId: string, modId: ModId): Promise<ModTransactionResult>;
  prepare(installationId: string, modId: ModId, operation: ModOperation, source?: ModSource): Promise<ModPreview | ModPrepareFailure | null>;
  commit(token: string): Promise<ModTransactionResult>;
  launch(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  openSource(modId: ModId): Promise<void>;
  /** Make the Steam setting changes a route needs, when that is safe (see ModSetup.canConfigure). */
  configureSteam(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  /** Stop a download started by prepare(…, 'download'). */
  cancelDownload(): Promise<void>;
  /** Whether the mods catalog on this device is failing closed (unreadable anti-rollback data). */
  catalogStatus(): Promise<ModsCatalogStatus>;
  /** Clear the saved mods catalog and its rollback floor, then fetch it again. Installed mods are untouched. */
  resetCatalog(): Promise<void>;
}
