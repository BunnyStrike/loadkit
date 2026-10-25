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
  /** What the catalog says about the mod, for people to read. Absent on a release rebuilt from a receipt. */
  about?: { authors: string[]; year?: number; summary: string };
}
/** What a mod's rows and pages show about it: credits, a summary, its size and where its artwork is. All from the signed catalog. */
export interface ModAbout {
  authors: string[];
  year?: number;
  summary: string;
  /** The author's page, for opening in the browser. It is never loaded as an image or a frame. */
  sourceUrl: string;
  /** The download, in bytes. */
  sizeBytes: number;
  /** Addresses of images main has saved and checked against the catalog's hash. Never a publisher's address; an image not saved yet is absent. */
  artwork: { cover?: string; capsule?: string; hero?: string; logo?: string };
}
/** The reading text for a catalog release; undefined for a release that carries none (one rebuilt from a receipt). `artwork` is what main
 *  has verified and saved (mods/art-cache.ts): the release's own publisher addresses are deliberately not used here. */
export function modAbout(release: ModRelease, artwork: ModAbout['artwork'] = {}): ModAbout | undefined {
  if (!release.about) return undefined;
  return { ...release.about, sourceUrl: release.sourceUrl, sizeBytes: release.archive.bytes, artwork };
}
/** Where a mod stands with the signed catalog. `unavailable`: the catalog could not be read, so nothing is known about it right now. */
export type ModCatalogState = 'listed' | 'withdrawn' | 'unavailable';
/** Said wherever a mod's details cannot be had because the catalog could not be read. */
export const CATALOG_UNAVAILABLE_COPY = "Mod details aren't available right now.";
/** Steam settings a route needs before it can qualify. Loadkit fills them in when it safely can. */
export interface ModSetup {
  steps: { id: 'proton' | 'windows-files' | 'launch-options'; done: boolean; label: string }[];
  /** Loadkit can make the Proton selection itself: nothing else is selected. With Steam open it restarts Steam briefly to do so. */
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
  /** How Loadkit starts the mod's window, when it picks the shape itself (the Settings tab says so). */
  display?: ModRelease['display'];
  /** Only while Play is offered. `tested: false` still plays; `differs` names what is not what the release was tested on
   *  ('mod files' | 'Half-Life version' | 'Proton version'). It never blocks Play (`canLaunch` ignores it). */
  tested?: { tested: boolean; differs?: string[] };
  /** The mod has its own tile in Steam (see main/mods/steam-tile.ts). False where tiles are not offered or Steam's shortcuts cannot be read. */
  inSteam: boolean;
  /** `withdrawn`: installed on this device but no longer in the signed catalog. It can still be played and removed. `unavailable`: the
   *  catalog could not be read, so that is all that is known (an installed copy still plays and removes). */
  catalogState: ModCatalogState;
  /** Credits, summary, size and artwork from the catalog. Absent for a mod that has left the catalog. */
  about?: ModAbout;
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
  /** Committing this removal restarts Steam (it is the last mod and Steam is running): say so before the person confirms. */
  restartsSteam?: boolean;
  /** This removal also removes the mod's tile from Steam. */
  removesSteamTile?: boolean;
}
export interface ModTransactionResult {
  ok: boolean;
  state: 'installed' | 'removed' | 'conflict' | 'recovery-needed';
  reason?: string;
  conflicts?: { path: string; reason: string }[];
  /** Removing the last mod put Half-Life's Steam setting back by restarting Steam; Loadkit is about to restart too. */
  restarting?: boolean;
  /** Nothing was done: this removal would restart Steam and the person has not agreed. The preview is still open. */
  needsRestart?: boolean;
  /** Something the person should know that does not undo the change (e.g. Steam's setting could not be put back). */
  notice?: string;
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
/** What Loadkit says about changing Steam's own settings (config.vdf, shortcuts.vdf) by briefly restarting Steam. */
export const STEAM_CHANGE_COPY = {
  confirm: 'Steam will restart for a few seconds to finish this.',
  success: 'Steam settings updated.',
  failure:
    "Steam didn't keep the change, so Loadkit put your settings back. Try again, or switch to Desktop Mode and retry.",
  stuck: "Steam didn't close in time, so Loadkit left your settings alone. Try again, or switch to Desktop Mode and retry.",
  /** The change could not be undone either: say where the originals are. `backupDir` is the full path. */
  unrestored: (backupDir: string) =>
    `Steam didn't keep the change, and Loadkit couldn't put your settings back. Your originals are saved in ${backupDir}.`,
  /** The process making the change ended without saying how it went. */
  unfinished: (backupDir: string) =>
    `Loadkit couldn't finish changing Steam's settings. If anything changed, your original settings are saved in ${backupDir}.`,
} as const;
/** A shortcut the person already has under the name a mod's tile would take. It is never renamed, replaced or removed. */
export const tileNameClashCopy = (title: string) => `You already have a Steam tile called ${title}. Rename or remove it in Steam, then try again.`;
/** How adding or removing a mod's Steam tile went. `needsRestart`: Steam is running and the person has not agreed to restart it, so nothing was done. */
export type SteamTileResult =
  | { ok: true; restarting: boolean; note?: string }
  | { ok: false; reason: string }
  | { needsRestart: true };
/** A Steam tile runs Loadkit from one fixed path, and a file named with its version moves with every update. */
export const VERSIONED_APPIMAGE_TILE_COPY =
  'Loadkit is running from a versioned file, so a Steam tile would stop working after the next update. Rename it to Loadkit-x86_64.AppImage first.';
/** The outcome of a Steam change that finished after Loadkit restarted. */
export interface SteamChangeResult {
  ok: boolean;
  reason?: string;
}
/** A mod installed on a device, and the release it is at (from its receipt). */
export interface InstalledMod {
  modId: ModId;
  releaseId: string;
}
/** A device that reported its installed mods to the account (this one included). */
export interface ModDevice {
  deviceId: string;
  deviceName: string;
  mods: InstalledMod[];
  reportedAt: string;
  /** This is the device that is asking. Set by main, never reported by a device. */
  thisDevice?: boolean;
}
/** A mod that is in the account library or installed on this device, with what Games needs to draw its tile. */
export interface ModLibraryMod {
  modId: ModId;
  title: string;
  inLibrary: boolean;
  installed: boolean;
  catalogState: ModCatalogState;
  about?: ModAbout;
}
export interface ModsApi {
  list(gameKey: string): Promise<ModView[]>;
  chooseSteamRoot(): Promise<boolean>;
  cancel(token: string): Promise<void>;
  recover(installationId: string, modId: ModId): Promise<ModTransactionResult>;
  prepare(installationId: string, modId: ModId, operation: ModOperation, source?: ModSource): Promise<ModPreview | ModPrepareFailure | null>;
  /** `allowRestart`: the person was told that Steam would restart (ModPreview.restartsSteam) and agreed. Main checks anyway. */
  commit(token: string, allowRestart?: boolean): Promise<ModTransactionResult>;
  launch(installationId: string, modId: ModId): Promise<{ ok: boolean; reason?: string }>;
  openSource(modId: ModId): Promise<void>;
  /** Make the Steam setting changes a route needs, when that is safe (see ModSetup.canConfigure). */
  configureSteam(installationId: string, modId: ModId, allowRestart?: boolean): Promise<{ ok: boolean; reason?: string; restarting?: boolean; needsRestart?: boolean }>;
  /** The outcome of a Steam change that finished while Loadkit was restarting, until it has been shown once. */
  steamChangeResult(): Promise<SteamChangeResult | null>;
  /** Forget that outcome: call it once it is on screen. */
  dismissSteamChangeResult(): Promise<void>;
  /** Put the mod in Steam as its own tile, which starts it through Loadkit. Changes Steam's files, so a running Steam is restarted
   *  briefly: without `allowRestart` it answers `needsRestart` and does nothing. Already there: nothing to do. */
  addToSteam(modId: ModId, options?: { allowRestart?: boolean }): Promise<SteamTileResult>;
  /** Take the mod's tile out of Steam, the same way. Only a tile Loadkit made for this mod is removed. */
  removeFromSteam(modId: ModId, options?: { allowRestart?: boolean }): Promise<SteamTileResult>;
  /** A Steam tile (or a second Loadkit) asked to play this mod. Called with each request once, and only after this subscribed,
   *  so a request made while Loadkit was starting is held for it. Returns the way to stop listening. */
  onPlayRequest(listener: (modId: ModId) => void): () => void;
  /** Stop a download started by prepare(…, 'download'). */
  cancelDownload(): Promise<void>;
  /** Whether the mods catalog on this device is failing closed (unreadable anti-rollback data). */
  catalogStatus(): Promise<ModsCatalogStatus>;
  /** Clear the saved mods catalog and its rollback floor, then fetch it again. Installed mods are untouched. */
  resetCatalog(): Promise<void>;
  /** The mod ids in the library, newest first: the account's when signed in (with what is still waiting to be sent),
   *  the local list when not. A mod stays here when it is removed from this device. */
  libraryMods(): Promise<ModId[]>;
  /** Devices on the account that reported their installed mods in the last 90 days, most recent first. Empty when signed out or offline. */
  modDevices(): Promise<ModDevice[]>;
  /** Add the mod to the library (the account's when signed in, this device's when not). Installing a mod does this by itself. */
  addToLibrary(modId: ModId): Promise<void>;
  /** Take the mod out of the library only. It stays installed on any device that has it. */
  removeFromLibrary(modId: ModId): Promise<void>;
}
/** What main's mod service implements: everything except the push the preload bridge makes out of IPC events. */
export type ModsMainApi = Omit<ModsApi, 'onPlayRequest'>;
