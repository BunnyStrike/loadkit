import type { CatalogV2 } from "@rig/catalog/catalog-format-v2";
import type { ProfileLayer } from './launch-profile';
import type { OwnedSteamGame, SteamLibraryState } from './steam';
import type { FlagState, SetBetaResult } from './flags';
import type { MinecraftState, Tile } from './minecraft';
import type { ManagedGameInstall } from './game-install';
import type { TelemetryResult, TelemetryState } from './telemetry';
import type { RendererTestChannelEvent } from './test-channel';

export type OSPlatform = 'linux' | 'macos' | 'windows';
export type InputModality = 'mouse' | 'keyboard' | 'gamepad' | 'touch';
export type DisplayMode = 'desktop' | 'handheld' | 'tv';
export type NavIntent =
  | 'up' | 'down' | 'left' | 'right'
  | 'scrollUp' | 'scrollDown' | 'scrollLeft' | 'scrollRight'
  | 'pageUp' | 'pageDown'
  | 'confirm' | 'back' | 'altAction' | 'tabPrev' | 'tabNext' | 'menu' | 'search';
export type GlyphFamily = 'xbox' | 'playstation' | 'nintendo' | 'steamdeck' | 'generic';

export type DeviceClassSlug =
  | 'steamdeck-lcd'
  | 'steamdeck-oled'
  | 'steam-machine'
  | 'bazzite-desktop'
  | 'generic-linux'
  | 'generic-desktop';

export interface PlatformInfo {
  os: OSPlatform;
  /** `process.platform` verbatim, alongside the friendlier `os` above. Both are needed and
   *  neither is derivable from the other without lying: `os` is a three-value UI vocabulary
   *  (`toOS` maps everything that isn't darwin/win32 to 'linux'), while `sources[].platform` in
   *  the catalog is keyed on Node's own values. The renderer needs THIS one to ask
   *  `resolveSource(entry, platform)` the same question the dispatcher asks — round-tripping
   *  through `os` would answer 'linux' on a FreeBSD box that has no Linux source at all. */
  nodePlatform: NodeJS.Platform;
  isSteamDeck: boolean;
  isGameMode: boolean;
  deviceClass: DeviceClassSlug;
  screen: { width: number; height: number };
}

/** One platform-specific way to get an app installed. `runnerType` is a string, not a
 *  literal union: it is wire data keyed against the runner registry (installer/registry.ts)
 *  at dispatch time, not validated by the type system — an unknown value is a data problem
 *  (NotImplementedError), not a type error. */
export interface AppSource {
  platform: NodeJS.Platform;
  runnerType: string;
  installSource: string;
  sha256?: string;
  launchTarget?: string;
}

export interface AppEntry {
  id: string;
  name: string;
  url: string;
  category: string;
  subCategory?: string;
  art: Partial<Record<AssetKind, ResolvedAsset>>;
  // The legacy top-level runnerType/installSource/sha256 triple is gone — Task 7's migration
  // folded every catalog row into `sources[]` and the feed stopped emitting the old shape.
  // `resolveSource` in installer/index.ts reads ONLY `sources`.
  sources?: AppSource[];
}

export interface Session {
  userId: string;
  email: string;
  name?: string;
  /** Present when the server reports it: false means price-alert email can't reach this address yet. */
  emailVerified?: boolean;
}

export interface AuthResult {
  ok: boolean;
  error?: string;
  session?: Session;
}

export interface DeviceLoginStart {
  userCode: string;
  verificationUriComplete: string;
  /** ISO timestamp */
  expiresAt: string;
  /** seconds between polls */
  interval: number;
}

export type DeviceLoginPoll =
  | { status: 'pending'; interval: number }
  | { status: 'approved'; session: Session }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'error' }
  /** The server confirmed the device code and a token was stored, but getSession could not
   *  confirm a session for it after a few retries (see main/auth.ts's pollDeviceLogin). This is
   *  terminal like 'approved', WITHOUT a Session to hand back — the renderer must stop polling
   *  and show "signed in" rather than rolling a fresh code over a token that is, in fact,
   *  already stored. */
  | { status: 'unconfirmed' };

export interface LibraryData {
  favorites: string[];
  recent: { slug: string; at: string }[];
  /** Newest first. Absent when the API predates pinned games. */
  pinnedGames?: { gameKey: string; pinnedAt: string }[];
  /** Main-process bookkeeping: the user id `pinnedGames` belongs to (the cache is never shown to another user). */
  pinOwner?: string;
}

/** What the Games grid shows beside a tile, computed in main and cached (main/game-status.ts). */
export type GameStatus = { installing?: { percent: number; queued?: boolean }; needsRepair: boolean; updateReady: boolean; unappliedFixes: number; unappliedFixIds: string[] };

export type DeveloperKey = { fingerprint: string; type: string; comment: string };
export type DeveloperHistoryEntry = { at: number; event: 'on' | 'off' | 'timeout' | 'extended' | 'login' | 'key-added' | 'key-removed' | 'mode-on' | 'mode-off' | 'tool-on' | 'tool-off'; detail?: string };
/** The developer-mode tools, each with its own switch (LOAD-171). Only `agent` listens on anything,
 *  and only on a local unix socket. `push` only reads a folder in Loadkit's own data. */
export const DEVELOPER_TOOL_IDS = ['logs', 'doctor', 'keepAwake', 'shell', 'push', 'agent'] as const;
export type DeveloperToolId = typeof DEVELOPER_TOOL_IDS[number];
export type DeveloperPushedBuild = { name: string; size: number; sha256: string; at: number; valid: boolean; problem?: string };
export type DeveloperPushedRecipe = { name: string; size: number; at: number; valid: boolean; problem?: string; recipeId?: string; title?: string; steps?: number };
/** One uploaded build of a pushed game. `build` is its UTC time and commit, newest sorts last as text. */
export type DeveloperPushedGameBuild = { build: string; valid: boolean; problem?: string; notes?: string };
/** A game pushed here for testing (LOAD-181). `track` is the one this device plays. Builds are newest first. */
export type DeveloperPushedGame = {
  id: string; name: string; track: string;
  tracks: Array<{ name: string; builds: DeveloperPushedGameBuild[] }>;
  running?: { track: string; build: string; startedAt: number };
  lastRun?: { track: string; build: string; endedAt: number; code: number | null; signal: string | null };
};
export type DeveloperToolsStatus = {
  on: Record<DeveloperToolId, boolean>;
  keepAwake: { active: boolean; error?: string };
  agent: { listening: boolean; socketPath?: string; tokenPath?: string; error?: string; lastUsedAt?: number };
  push: { inboxPath?: string; builds: DeveloperPushedBuild[]; recipes: DeveloperPushedRecipe[]; games?: DeveloperPushedGame[]; error?: string; runBlocked?: string };
};
/** One read-only check in the device doctor. `fix` is a command shown to the person, never run. */
export type DoctorCheck = { id: string; label: string; state: 'ok' | 'warn' | 'fail' | 'unknown'; detail: string; fix?: string };
export type DoctorReport = {
  at: number;
  checks: DoctorCheck[];
  tailscale: { installed: boolean; running: boolean; ssh?: boolean; name?: string; dnsName?: string; ipv4?: string; sshCommand?: string };
  wakeOnLan: { interface?: string; mac?: string; wol?: string };
};
export type DeveloperLogs = { lines: string[]; engineNote: string };
/** Screens the agent tool may open by name: the ones that need nothing else to show. */
export const AGENT_ROUTES = ['library', 'games', 'apps', 'guides', 'downloads', 'settings', 'account'] as const;
export type AgentRoute = typeof AGENT_ROUTES[number];
export type DeveloperExportResult = { ok: true; path: string } | { ok: false; error: string };
/** Outcome of turning developer access on or extending it. `error` is a plain reason for the person. */
export type DeveloperAccessResult = { ok: true } | { ok: false; error: string };
export type DeveloperStatus = {
  available: boolean;            // Linux. LAN SSH itself also needs sshd + systemd-run: see access.unavailableReason
  unavailableReason?: string;
  unlocked: boolean;
  access: { on: boolean; endsAt?: number; user: string; port: 2222; address?: string; command?: string; firewallBlocked?: boolean; firewallCommand?: string; error?: string;
    /** Why LAN SSH can't run on this device (no sshd, no systemd-run). The other tools still work. */
    unavailableReason?: string };
  keys: DeveloperKey[];
  pairing?: { url: string; code: string; pendingKey?: DeveloperKey; firewallBlocked?: boolean; firewallCommand?: string };
  /** Why the pairing page last stopped listening, so the screen can say. Cleared on the next start. */
  pairingClosed?: { reason: 'too-many-codes' | 'timeout' | 'error' | 'confirmed' | 'cancelled'; error?: string };
  /** Folders that sshd (StrictModes) would reject because they are group/world-writable. */
  keyFolderProblems?: Array<{ dir: string; command: string }>;
  devtools: { enabled: boolean; live: boolean; tunnelCommand?: string };
  /** Full path of the `loadkit-logs` helper (shown while access is on). */
  logScriptPath?: string;
  history: DeveloperHistoryEntry[];   // newest first, max 50
  /** The per-tool switches and what they are doing. Absent where developer mode can't exist. */
  tools?: DeveloperToolsStatus;
};

export interface LoadkitApi {
  /** Developer mode: send one of this device's unverified recipe files to LoadKit for review. */
  sendRecipeDraft(recipeId: string): Promise<import('./recipe-trust').RecipeDraftSendResult>;
  mods: import('./mods').ModsApi;
  gameStorage: import('./game-storage').GameStorageApi;
  gameInstall: import('./game-install').ManagedGameInstallApi & {
    onChanged(cb: (job: import('./game-install').ManagedGameInstall) => void): () => void;
  };
  epicInstall: import('./game-install').ManagedEpicInstallApi & {
    onChanged(cb: (job: import('./game-install').ManagedGameInstall) => void): () => void;
  };
  launchProfile: import('./launch-profile-api').LaunchProfileApi;
  accountSync: import('./account-sync').AccountSyncApi;
  steam: import('./steam').SteamAccountApi;
  gog: import('./gog').GogAccountApi;
  epic: import('./epic').EpicAccountApi;
  getCatalog(): Promise<AppEntry[]>;
  /** Install guides, live-then-cache. Never rejects — see main/guides.ts. */
  getGuides(): Promise<GuidesResult>;
  getPlatformInfo(): Promise<PlatformInfo>;
  getSteamStatus(): Promise<SteamStatus>;
  getGameLibrary(): Promise<GameLibraryEntry[]>;
  /** Managed GOG + Epic installs for the Downloads page (non-canceled, newest first). */
  listJobs(): Promise<JobSummary[]>;
  /** Calls cb with the current list right after subscribing, then on every (coalesced) change. */
  onJobsChanged(cb: (jobs: JobSummary[]) => void): () => void;
  /** Device-local activity history, newest first. */
  listActivity(limit?: number): Promise<ActivityEntry[]>;
  /** Calls cb with the current history right after subscribing, then whenever an entry is added. */
  onActivity(cb: (entries: ActivityEntry[]) => void): () => void;
  /** Per-game status keyed by libraryGameKey. Cached in main; pushed on change. */
  getGameStatuses(): Promise<Record<string, GameStatus>>;
  /** Calls cb with the current map right after subscribing, then on every change. */
  onGameStatusesChanged(cb: (statuses: Record<string, GameStatus>) => void): () => void;
  getGameCatalogStatus(): Promise<GameCatalogStatus | null>;
  onGameCatalogChanged(listener: () => void): () => void;
  /** Games were added to or taken out of the library from outside the screen (a pushed test game). */
  onLibraryChanged(listener: () => void): () => void;
  /** When each installed game was last launched from LoadKit, newest first, keyed by
   *  libraryGameKey (`store:appId`). Local only (main/game-recents.ts). */
  getGameRecents(): Promise<{ key: string; at: string }[]>;
  /** Version + update health, for the About section in Settings. Deliberately a separate call
   *  from the TopBar's status subscription: the TopBar stays quiet about failures (an offline
   *  device must look normal), while Settings tells the truth to someone who went looking. */
  getAppInfo(): Promise<AppInfo>;
  /** Renderer-side facts; main merges its own and writes the snapshot file. Fire-and-forget. */
  writeDiagnosticsSnapshot(renderer: {
    display: DiagnosticsSnapshot['display'];
    input: DiagnosticsSnapshot['input'];
    nav?: DiagnosticsSnapshot['nav'];
  }): Promise<{ path: string } | null>;
  /** The diagnostics snapshot (refreshed first), pretty-printed, for "Copy diagnostics". */
  readDiagnostics(): Promise<string>;
  isAddedToSteam(entry: AppEntry): Promise<boolean>;
  addToSteam(entry: AppEntry): Promise<AddResult>;
  removeFromSteam(entry: AppEntry): Promise<void>;
  launchExternal(entry: AppEntry): Promise<void>;
  installChrome(): Promise<InstallResult>;
  isInstalled(entry: AppEntry): Promise<boolean>;
  installApp(entry: AppEntry): Promise<InstallResult>;
  uninstallApp(entry: AppEntry): Promise<void>;
  updateApp(entry: AppEntry): Promise<InstallResult>;
  launchApp(entry: AppEntry): Promise<void>;
  onInstallProgress(cb: (p: InstallProgress) => void): () => void;
  /** `node` is the source evdev device node(s); sent only while the test channel is on. */
  onGamepadIntent(cb: (intent: NavIntent, node?: string) => void): () => void;
  /** True while loadkit-engine reads the pads, so Chromium's copy of each press must be ignored. Delivers the current
   *  answer first, then every change. */
  onEngineOwnsPads(cb: (owns: boolean) => void): () => void;
  /** Small poll-friendly snapshot of the main-process evdev gamepad reader — `devices` is a
   *  COUNT (unlike GamepadReaderSnapshot.devices, an array), because this exists for one thing:
   *  NoControllerHint's `desktopLayout` case (see noControllerHint.ts). Devices open with zero
   *  intents ever emitted is the signature of Steam feeding a Desktop layout — the emulated pad
   *  node exists but Steam never routes real button/HAT events to it. */
  getGamepadReaderStats(): Promise<{ devices: number; eventsRead: number; intentsEmitted: number }>;
  /** True while a game in front of Loadkit owns the controller (main/gamepad/game-gate.ts). */
  gamepadHeld(): Promise<boolean>;
  /** Asks Steam for its on-screen keyboard. False when Steam isn't in charge here or no Steam pad could work it. */
  openSteamKeyboard(): Promise<boolean>;
  /** The on-device test channel (shared/test-channel.ts). `enabled()` is false unless `<userData>/test-channel`
   *  exists; `emit` is not awaited and main drops it when the channel is off. */
  testChannel?: { enabled(): Promise<boolean>; emit(e: RendererTestChannelEvent): void };
  signIn(email: string, password: string): Promise<AuthResult>;
  signUp(email: string, password: string, name?: string): Promise<AuthResult>;
  signOut(): Promise<void>;
  getSession(): Promise<Session | null>;
  /** Open the hosted account page (email verification) in the system browser. */
  openAccountPage(): Promise<void>;
  /** "Sign in with your phone": begin an RFC 8628 device-code sign-in. null = unavailable. */
  startDeviceLogin(): Promise<DeviceLoginStart | null>;
  /** One poll of the pending phone sign-in. On `approved` the session is already stored. */
  pollDeviceLogin(): Promise<DeviceLoginPoll>;
  cancelDeviceLogin(): Promise<void>;
  getLibrary(): Promise<LibraryData>;
  toggleFavorite(slug: string, on: boolean): Promise<void>;
  recordLaunch(slug: string): Promise<void>;
  /** Pinned games' keys (`libraryGameKey`), newest first. Local when signed out, the account's when signed in. */
  getPinnedGames(): Promise<string[]>;
  setGamePinned(gameKey: string, on: boolean): Promise<void>;
  /** Delivers the current list immediately, then after every change. */
  onPinnedGamesChanged(cb: (keys: string[]) => void): () => void;
  getUpdateStatus(): Promise<UpdateStatus>;
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void;
  /** "Restart to update": install the downloaded update now. See `InstallUpdateResult` for what
   *  comes back; on success the app is quitting by the time the promise resolves. */
  installUpdateNow(): Promise<InstallUpdateResult>;
  /** Quit the app. Exists because in Game Mode there is no window chrome, no native menu and no
   *  keyboard: without an in-app control the only way out was Steam's own Exit Game. Resolves
   *  true when the quit was requested (the benchmark quit guard may still hold it). */
  quit(): Promise<boolean>;
  /** Hidden Linux-only developer mode (see main/developer). */
  developer: {
    getStatus(): Promise<DeveloperStatus>;
    unlock(): Promise<void>;
    hide(): Promise<void>;
    setAccess(on: boolean): Promise<DeveloperAccessResult>;
    /** Relaunches Loadkit with DevTools allowed (or not); the SSH access carries on across it. */
    setDevtools(on: boolean): Promise<DeveloperAccessResult>;
    /** Adds an hour to running access. */
    extend(): Promise<DeveloperAccessResult>;
    /** Add-a-key screen opened: starts the pairing page (fresh code). */
    startPairing(): Promise<DeveloperAccessResult>;
    /** Add-a-key screen left: closes the pairing page and drops any unconfirmed key. */
    stopPairing(): Promise<void>;
    /** Answer to the fingerprint of the key the laptop sent. Only an accept saves it. */
    confirmPairedKey(accept: boolean): Promise<DeveloperAccessResult>;
    removeKey(fingerprint: string): Promise<DeveloperAccessResult>;
    listExistingKeys(): Promise<DeveloperKey[]>;
    addExistingKey(fingerprint: string): Promise<DeveloperAccessResult>;
    /** Deletes the developer log files. */
    clearLogs(): Promise<DeveloperAccessResult>;
    /** Turns one developer tool on or off. Every tool starts off. */
    setTool(tool: DeveloperToolId, on: boolean): Promise<DeveloperAccessResult>;
    /** Recent app log lines (needs the logs tool on). */
    getLogs(): Promise<DeveloperLogs>;
    /** Writes the recent log lines to a file in Loadkit's logs folder and returns its path. */
    exportLogs(): Promise<DeveloperExportResult>;
    /** Runs the read-only device checks (needs the doctor, shell or keep-awake tool on). */
    runDoctor(): Promise<DoctorReport | null>;
    /** Rescans the push inbox (needs the push tool on). */
    rescanInbox(): Promise<DeveloperAccessResult>;
    /** Removes one pushed build or recipe file from the inbox. */
    removePushed(kind: 'build' | 'recipe', name: string): Promise<DeveloperAccessResult>;
    /** Pushed games: start or stop one, choose the track this device plays, or delete all its builds. */
    playPushedGame(id: string): Promise<DeveloperAccessResult>;
    stopPushedGame(id: string): Promise<DeveloperAccessResult>;
    followTrack(id: string, track: string): Promise<DeveloperAccessResult>;
    removePushedGame(id: string): Promise<DeveloperAccessResult>;
    /** Quits this Loadkit and starts a pushed build in its place (Desktop Mode only for now). */
    runBuild(name: string): Promise<DeveloperAccessResult>;
    /** Makes a new agent token; the old one stops working. */
    rotateAgentToken(): Promise<DeveloperAccessResult>;
    /** Delivers the current status immediately, then after every change. */
    onChanged(cb: (status: DeveloperStatus) => void): () => void;
    /** The agent tool asked to open a screen. Only fires while that tool is on. */
    onAgentNavigate(cb: (route: AgentRoute) => void): () => void;
  };
  flags: {
    get(): Promise<FlagState>;
    setBeta(on: boolean): Promise<SetBetaResult>;
  };
  telemetry: {
    get(): Promise<TelemetryState>;
    decide(on: boolean): Promise<TelemetryResult>;
    setEnabled(on: boolean): Promise<TelemetryResult>;
    resetInstallId(): Promise<TelemetryResult>;
  };
  // Gated behind the `minecraftTiles` flag: with the flag off these channels are NOT registered
  // in main, so every call rejects. The renderer must check useFlag('minecraftTiles') before
  // calling, exactly as the flag system intends.
  minecraft: {
    state(): Promise<MinecraftState>;
    pin(tile: Tile): Promise<MinecraftState>;
    unpin(key: string): Promise<MinecraftState>;
    launch(tile: Tile): Promise<void>;
  };
  // One-button launch for a scanned InstalledGame (Steam/Epic), via gameLaunchSpec's protocol
  // URL. `reason` is set on failure: 'unsupported-store' (no launch spec for this store) or
  // 'open-failed' (shell.openExternal rejected — e.g. no handler registered for the protocol).
  battleNetStatus(): Promise<{ supported: boolean; installed: boolean }>;
  openBattleNet(): Promise<{ ok: boolean; reason?: string }>;
  getBattleNet(): Promise<void>;
  launchGame(installed: InstalledGame): Promise<{ ok: boolean; reason?: string; notice?: string }>;
  // Manual add-a-game (Task 3): the native file dialog is the ONLY source of an exec path
  // (security — no free-text path entry), `addManualGame` re-validates it exists server-side
  // regardless, and the returned/persisted record feeds getGameLibrary's merge (manual-add.ts).
  pickGameExecutable(): Promise<string | null>;
  addManualGame(input: { exec: string; name?: string }): Promise<{ ok: true; game: ManualGame } | { ok: false; reason: string }>;
  removeManualGame(id: string): Promise<void>;
  // Presentation (windowed-desktop vs. fullscreen-big-picture) manual override — see
  // resolveWindowMode/presentation-store.ts in main. 'auto' defers to platform detection.
  getPresentation(): Promise<Presentation>;
  setPresentation(v: Presentation): Promise<void>;
  // Apply engine (Task 5): one-tap apply/revert for a recipe's config-edit/artifact steps, backed
  // by main/apply/index.ts (planRecipe/applyRecipe/revertRecipe/recipeApplyStatus). `installDir`
  // comes from the caller's LibraryGame.installed.installDir — the apply engine itself never
  // scans disk to find it.
  planRecipeApply(input: { recipe: RecipeEntry; installDir: string; gameKey: string }): Promise<PlanRecipeApplyResult>;
  applyRecipe(input: RecipeApplyRequest): Promise<ApplyRecipeResult>;
  listRecipeRecovery(gameKey: string): Promise<RecipeRecoveryEntry[]>;
  revertRecipe(recipeId: string, gameKey: string): Promise<{ ok: boolean }>;
  recipeApplyStatus(input: RecipeApplyRequest): Promise<RecipeApplyStatus>;
}

// Wire-shape mirrors of main/apply/types.ts's PlannedChange/PlanRecipeResult/ApplyResult.
// Re-declared here (not imported) on purpose: main/apply/types.ts imports RecipeEntry/StepEntry
// FROM this file, so importing back would be a shared/types <-> main/apply cycle. The preload/
// renderer boundary only ever needs this JSON-serializable shape, never the apply engine's own
// module — see main/apply/index.ts's PlanRecipeResult/ApplyResult for the source of truth.
export type AppliedChange =
  | { kind: 'config-edit'; stepIndex: number; targetPath: string; before: string | null; after: string; summary: string; containmentRoot?: string }
  | {
      kind: 'artifact';
      stepIndex: number;
      targetPath: string;
      artifact: ArtifactRef;
      summary: string;
    }
  | {
      kind: 'archive';
      stepIndex: number;
      targetPath: string;
      artifact: ArtifactRef;
      summary: string;
    }
  | { kind: 'profile'; stepIndex: number; layerPatch: Omit<ProfileLayer, 'source'>; summary: string };

export interface RecipeApplyRequest {
  recipe: RecipeEntry; installDir: string; gameKey: string;
  /** Set only by the pre-launch auto-apply. Main then refuses any recipe that is not automatic
   *  (see shared/recipe-automation.ts) or whose plan leaves any step to a person. */
  automatic?: boolean;
}
export type RecipeInstallState = 'installed' | 'partial' | 'not-installed' | 'unknown' | 'waiting-first-launch' | 'finishing';
export interface RecipeApplyStatus {
  applied: boolean;
  canRevert?: boolean;
  installState: RecipeInstallState;
  removedSinceApplied: boolean;
  updatedUpstream: boolean;
  /** True only when the engine can execute every step on this disk right now (a real plan with no
   *  manual or refused step). A recipe that is not automatable never reports `installed`. */
  automatable: boolean;
  /** Loadkit applied this recipe before (same steps), and a step that was waiting on the game's
   *  first launch can now be planned: the automatic apply may finish it. Reported with
   *  `installState: 'finishing'`. */
  resumable?: boolean;
  /** No person ever applied these steps, Loadkit did: only a trust level may finish them. */
  startedAutomatically?: boolean;
}

export interface PlanRecipeApplyResult {
  planned: AppliedChange[];
  /** Steps whose target the game has not created yet; planned again on the next launch. */
  waiting?: { stepIndex: number; reason: string }[];
  manual: { stepIndex: number; reason: string }[];
  refused: { stepIndex: number; reason: string }[];
}

export type ApplyRecipeResult =
  /** `waitingReason` is set when nothing was written because every remaining step waits on the game's first launch. */
  | { ok: true; appliedCount: number; manualCount: number; waitingReason?: string }
  | { ok: false; reason: string; recoveryNeeded?: boolean };

/** Manual presentation override. Kept here (not just in main/window.ts) so the renderer can
 *  import it without reaching into a main-only module. */
export type Presentation = 'auto' | 'desktop' | 'big-picture';

// APPENDED to existing src/shared/types.ts (do not remove existing types)
export interface SteamUser {
  id: string;
  configDir: string;
  shortcutsVdf: string;
  gridDir: string;
}
export interface SteamStatus {
  steamInstalled: boolean;
  userCount: number;
  chrome: 'present' | 'missing' | 'n/a'; // n/a on non-Linux
}
export interface AddResult {
  added: boolean;
  needsSteamRestart: boolean;
  warnings: string[];
}
export interface InstallResult {
  ok: boolean;
  error?: string;
}
export type InstallPhase = 'download' | 'install' | 'done' | 'error';
export interface InstallProgress { id: string; phase: InstallPhase; percent: number | null; line?: string }

/** A game found by a local disk scan, from any supported store. `installDir` is the absolute
 *  install path — the thing recipes actually need, and the thing a store API cannot tell you.
 *
 *  `store` is OUR OWN locally-produced data (the scanner that found this entry knows exactly
 *  which store it came from), not wire data from an independently-deployed service — unlike
 *  StepEntry.kind, a literal union here is honest, not a false guarantee.
 *
 *  `libraryPath` is Steam-specific: the Steam library root the game was found under (there can
 *  be several — main disk, SD card, ...). Epic/Heroic installs have no equivalent "library
 *  root" concept (Heroic tracks per-game install paths and a separate prefix directory, not a
 *  set of library roots), so the field is optional rather than renamed to something
 *  store-neutral that would falsely imply every store shares this concept. Only the Steam
 *  scanner (steam/library-scan.ts) sets it. */
export interface InstalledGame {
  appId: string;
  name: string;
  installDir: string;
  /** `mod`: a mod of another game (`appId` is the mod id, `installDir` the base game's folder). It is not a game and never reaches the game launch or recipe paths. */
  store: 'steam' | 'epic' | 'gog' | 'battlenet' | 'manual' | 'mod';
  libraryPath?: string;
  /** When the store last saw this game played (ISO), from the store's own record: Steam's
   *  appmanifest `LastPlayed`. Absent when the store doesn't say or it was never played. Home
   *  merges it with LoadKit's own launch log, so games played from Steam count as recent too. */
  lastPlayedAt?: string;
  /** Set only on a Loadkit-managed install (today: Epic). Never set by a store scanner. */
  managed?: boolean;
  /** A Heroic-scanned copy of this same game exists; the managed copy is the one shown. */
  alsoIn?: 'heroic';
}

/** A game the user pointed us at directly (Task 1 of the manual add-a-game feature), rather than
 *  one a store scanner found on disk. `exec` is the absolute path (or command) launched in place
 *  of a recipe/store launch; `args` are passed through verbatim. Persisted by
 *  manual-games-store.ts — this interface is the on-disk record shape, not just an in-memory DTO. */
export interface ManualGame {
  id: string;
  name: string;
  exec: string;
  args?: string[];
}

// Mirrors apps/loadkit-catalog/lib/asset-resolver.ts — separate app, separate deploy, so it is
// deliberately re-declared rather than imported. Keep both in lockstep.
export const ASSET_KINDS = [
  'cover-2:3', 'capsule-wide', 'hero-wide', 'logo-transparent', 'icon', 'background',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** One resolved asset. Either `url` (hosted or locally resolved) or `ref` (still to be fetched
 *  on this machine), never both. */
export interface ResolvedAsset {
  url?: string;
  ref?: string;
  source?: string;
  anchor?: string;
  motionUrl?: string;
}

// The step kinds this build of the renderer knows how to display. This is NOT the wire type
// for StepEntry.kind (see below) — it is what the renderer's switch statement branches on.
// An installed client is long-lived and updates independently of the backend; the backend can
// start emitting an eighth kind (an operator adds one in Payload, or a deploy ships one) while
// an older binary is still running. The renderer falls back to an explicit "needs a newer
// version of Loadkit" placeholder for any kind not in this list (Task 12) rather than crashing
// or silently dropping the step.
export const KNOWN_STEP_KINDS = [
  'launch-option', 'config-edit', 'game-setting', 'deck-performance-setting',
  'artifact', 'proton-setting', 'manual', 'prefix-exec',
  'prefix-dependency', 'firmware-setting', 'archive',
] as const;
export type KnownStepKind = (typeof KNOWN_STEP_KINDS)[number];

/** The categories THIS BUILD can render. Same contract as KNOWN_STEP_KINDS: the backend deploys
 *  independently, so a newer category will reach an older binary. */
export const KNOWN_RECIPE_CATEGORIES = ['fix', 'patch', 'mod'] as const;
export type KnownRecipeCategory = (typeof KNOWN_RECIPE_CATEGORIES)[number];

/** The one serialized artifact shape (apps/loadkit-catalog/lib/game-entry.ts emits exactly
 *  this). `mutates` names EXISTING files the artifact modifies or replaces; absent/empty means
 *  it only adds files. `undo` says how to reverse it. Both drive a visible destructive-change
 *  warning — an artifact that rewrites the game's main executable must not look like one that
 *  drops a DLL alongside it. */
export interface ArtifactRef {
  name: string;
  originUrl: string;
  sha256: string;
  hostedUrl?: string;
  mutates?: { path: string; condition?: string }[];
  undo?: string;
  /** Set ONLY on artifacts adapted from the operator-signed catalog. It carries the signed pin
   *  (artifact id + revision) and, for a hosted download, the signed delivery identity, so main can
   *  rebuild the exact signed download descriptor and fetch it with `downloadVerified*`. The
   *  signed sha256 stays in `sha256`. Absent on unsigned legacy-feed artifacts. */
  signed?: SignedArtifactSource;
}
export type SignedArtifactSource =
  | { kind: 'origin'; artifact: { id: string; revision: number }; byteLength?: number }
  | { kind: 'hosted'; artifact: { id: string; revision: number }; deliveryId: string; downloadPath: string; byteLength: number };

export interface StepEntry {
  // Wire data from an independently-deployed service (apps/loadkit-catalog) — a literal union
  // here would assert a guarantee the network does not make. Compare against KNOWN_STEP_KINDS
  // at render time instead of trusting the type system to have validated this value.
  kind: string;
  note?: string;
  launchOption?: string;
  /** With target `loadkit-args`: whether `launchOption` is added to or removed from Loadkit's launch
   *  arguments. Optional and wire data: older catalogs never send it. */
  argAction?: 'add' | 'remove';
  // Where a launch-option/proton-setting step actually applies (steam-launch-options |
  // heroic-env | heroic-wine-version | prefix-env). Wire data — same reasoning as
  // StepEntry.kind: not narrowed to a literal union. See apps/loadkit-catalog/lib/game-entry.ts
  // and the research doc: a Heroic-launched game's Steam shortcut runs Heroic, not the game, so
  // Steam's launch-options box never reaches the game — the value must be rendered alongside
  // WHERE it goes, or a user will type a correct value into the wrong box.
  target?: string;
  /** What configFile is relative TO. Windows games under Proton write to the compatdata
   *  prefix, not the install dir, so install-dir-relative alone is not enough.
   *  Wire data — same reasoning as StepEntry.kind: not narrowed to a literal union. */
  configPathRoot?: string;
  configFile?: string;
  configKey?: string;
  configValue?: string;
  configFormat?: string;
  settingMenuPath?: string;
  settingOption?: string;
  settingValue?: string;
  deckSetting?: string;
  deckValue?: string;
  artifact?: ArtifactRef;
  artifactDest?: string;
  protonSetting?: string;
  manualText?: string;
  /** A Windows helper EXE that must be run inside the game's Proton prefix — the same
   *  serialized artifact shape `artifact` uses. No apply-engine exists yet; this renders as
   *  instructions, including the sha256, since a user is about to run a downloaded binary. */
  prefixExecArtifact?: ArtifactRef;
  prefixExecArgs?: string | null;
  /** A path, or (signed catalog) an instruction the catalog could not resolve to one. */
  prefixExecWorkingDir?: string | { kind: 'unresolved-instruction'; text: string } | null;
  // prefix-dependency: a Winetricks/Protontricks verb install, NOT an Artifact (see
  // game-entry.ts's depProvider field comment — there is no file to hash for a host-resolved
  // verb name).
  depProvider?: string;
  depComponents?: string[];
  depNote?: string;
  // firmware-setting: a device firmware/BIOS change (e.g. Steam Deck UMA buffer size). Riskier
  // and far less reversible than any other step kind — firmwareWarning must render as a visible
  // warning, not routine prose.
  firmwareSetting?: string;
  firmwareValue?: string;
  firmwareWarning?: string;
}

export interface RecipeEntry {
  qualification?: unknown;
  id: string;
  title: string;
  /** fix | patch | mod. Wire data — a literal union here would assert a guarantee the network
   *  does not make, exactly as with StepEntry.kind. Compare against KNOWN_RECIPE_CATEGORIES at
   *  render time; an unrecognized category must still RENDER (as "needs a newer version"),
   *  never be dropped, or a user is left believing they have seen everything that applies. */
  category: string;
  /** standard | drm-adjacent. Wire data — same reasoning as `category`. Drives the risk badge. */
  riskClass: string;
  /** Present for a `fix`; absent for a patch or mod, which have no symptom to state. */
  problem?: string;
  /** Plain text extracted from the Lexical rich-text fields, paragraphs joined by "\n\n".
   *  caveatsText is REQUIRED product behavior: a recipe must tell the user what it does NOT
   *  fix before they follow it. prerequisitesText is what must already be true before ANY
   *  step applies (install Heroic, sign in, install the game) — NOT a step, so it must not be
   *  confused with one on render. */
  prerequisitesText?: string;
  introText?: string;
  caveatsText?: string;
  steps: StepEntry[];
  // Wire data — an unrecognized class here is not an error: it simply never matches the
  // locally-detected DeviceClassSlug (see PlatformInfo below), so the recipe is correctly
  // not shown. That is the fail-safe behavior; a literal union would only hide the mismatch
  // behind a bad cast instead of letting it fail closed naturally.
  appliesTo: string[];
  provenance: { url: string; title?: string; supports: string }[];
  verifiedOn: { deviceClass: string; date: string; versions?: string; observed: string }[];
  /** Signed catalog only: the catalog's own recipe UUID. `id` stays the stable slug the legacy feed
   *  used, because the apply journal, revert records and per-recipe UI preferences are keyed by it. */
  catalogRecipeId?: string;
  /** Who stands behind the recipe, decided in main only. Absent on a signed recipe whose level is not known. */
  trust?: import('./recipe-trust').RecipeTrust;
  /** Signed catalog only: the signed policy forbids unattended apply, so the pre-launch auto-apply
   *  never treats this recipe as automatic (see isAutomaticRecipe). Lifted for one recipe by a signed
   *  trust level of `official` or `verified` (see main/recipe-trust.ts). */
  automaticApply?: false;
}

export interface RecipeRecoveryEntry { recipeId: string; appliedAt: string; recoveryNeeded: boolean }
type PublicRecipe = CatalogV2['games'][number]['recipes'][number];
type PublicStep = PublicRecipe['steps'][number];
export type ReadOnlyStep = Exclude<PublicStep, { kind: 'prefix-dependency' }> | (Omit<Extract<PublicStep, { kind: 'prefix-dependency' }>, 'depComponents'> & { depComponents: string[] });
export interface ReadOnlyRecipe extends Pick<PublicRecipe, 'id' | 'title' | 'category' | 'riskClass' | 'problem' | 'appliesTo' | 'provenance' | 'verifiedOn' | 'downloads' | 'automaticApply'> {
  introText: string; prerequisitesText: string; caveatsText: string; steps: ReadOnlyStep[];
}
export interface CatalogView { games: GameEntry[]; status: GameCatalogStatus }
export interface GameCatalogStatus {
  /** `verified`: an accepted operator-signed catalog whose recipes the apply engine may use.
   *  `read-only`: nothing installable (first use before a verified copy, or unavailable). */
  mode: 'read-only' | 'verified';
  source: 'signed-cache' | 'bundled-seed' | 'unavailable';
  automaticApply: false;
  snapshotVerified: boolean;
  freshnessReason: 'fresh' | 'clock-behind' | 'policy-future' | 'policy-expired' | 'first-use' | 'unavailable';
  errorCode: string | null;
  version: number | null;
  issuedAt: number | null;
  expiresAt: number | null;
  policyFresh: boolean;
  refreshing: boolean;
  lastCheckedAt: number | null;
  nextRefreshAt: number | null;
  error: string | null;
}

export interface GameEntry {
  readOnlyCatalog?: GameCatalogStatus & { gameId: string | null; recipes: ReadOnlyRecipe[] };
  battleNetId?: string;
  appleSilicon?: import('./apple-silicon').AppleSiliconRecord[];
  id: string;
  name: string;
  steamAppId?: string;
  epicId?: string;
  gogId?: string;
  summary?: string;
  art: Partial<Record<AssetKind, ResolvedAsset>>;
  recipes: RecipeEntry[];
}

/** An installed game joined to its catalog row, if we have one.
 *  `InstalledGame` was already added to this file in Task 3 — do NOT redeclare it. */
/** An install guide, authored in the catalog admin and fetched at runtime. Body is Markdown —
 *  see apps/loadkit-catalog/collections/Guides.ts for why it is not Payload rich text. */
export interface GuideEntry {
  slug: string;
  title: string;
  summary: string;
  body: string;
  /** The catalog game id this guide is attached to, when one is. Most guides have none. */
  gameId?: string;
  /** Published game's slug, matching GameEntry.id; gameId is Payload's separate database id. */
  gameSlug?: string;
}

/** Where the guides on screen came from.
 *  - `live`     a successful fetch just now.
 *  - `cache`    the fetch failed; these are what this install last saw, and `fetchedAt` says when.
 *  - `unavailable` the fetch failed and there is nothing cached — which is NOT the same as
 *                  "there are no guides", and the UI must not present it as such. */
export type GuidesSource = 'live' | 'cache' | 'unavailable';

export interface GuidesResult {
  guides: GuideEntry[];
  source: GuidesSource;
  /** Epoch ms of the fetch these guides came from. Absent when `unavailable`. */
  fetchedAt?: number;
}

/** Metadata describes the ownership snapshot, independent of the local install scan. */
export type SteamOwnership = OwnedSteamGame & {
  store?: 'steam';
  source?: SteamLibraryState['source'];
  lastSyncedAt?: string | null;
  status?: NonNullable<SteamLibraryState['connection']>['status'];
};
export type GogOwnership = import('./gog').OwnedGogGame & {
  store: 'gog';
  source?: import('./gog').GogLibraryState['source'];
  lastSyncedAt?: string | null;
  status?: NonNullable<import('./gog').GogLibraryState['connection']>['status'];
};
export type EpicOwnership = Omit<GogOwnership, 'store'> & { store: 'epic' };
/** `lastPlayedAt` is real for Steam (OwnedSteamGame); GOG/Epic don't report it, so it is simply absent. */
/** A mod in the library that is not installed on this device. */
export interface ModOwnership { appId: string; name: string; store: 'mod' }
export type StoreOwnership = (SteamOwnership | GogOwnership | EpicOwnership | ModOwnership) & { lastPlayedAt?: string; playtimeMinutes?: number };
/** Set on a mod's library entry: what its tile and page need beyond the game-shaped fields. */
export interface LibraryModInfo {
  /** The mod is in the account library (as opposed to just installed here). */
  inLibrary: boolean;
  /** Half-Life, the game every mod needs today, is installed on this device. */
  halfLifeInstalled: boolean;
  catalogState: import('./mods').ModCatalogState;
  about?: import('./mods').ModAbout;
  /** The art its tile and page draw: the mod's own where it has some, else Half-Life's. */
  art: Partial<Record<AssetKind, ResolvedAsset>>;
}
export interface StoreGameMetadata {
  loading?: boolean;
  platforms?: OSPlatform[];
  cover?: string;
  checkedAt?: number;
}
export interface LibraryGame {
  /** Only on a mod's entry (`installed.store === 'mod'`). */
  mod?: LibraryModInfo;
  catalogStatus?: GameCatalogStatus;
  storeMetadata?: StoreGameMetadata;
  owned?: StoreOwnership;
  /** The managed copy of this game is shown; Heroic also has an install of it ("Also in Heroic"). */
  alsoIn?: 'heroic';
  installed: InstalledGame;
  game: GameEntry | null;
  applicableRecipes: RecipeEntry[];
}

/** Ownership never manufactures a local installation or a filesystem context. */
export interface OwnedLibraryGame {
  /** Only on a mod's entry (`owned.store === 'mod'`). */
  mod?: LibraryModInfo;
  catalogStatus?: GameCatalogStatus;
  storeMetadata?: StoreGameMetadata;
  installed: null;
  owned: StoreOwnership;
  game: GameEntry | null;
  applicableRecipes: RecipeEntry[];
}
export type GameLibraryEntry = LibraryGame | OwnedLibraryGame;
export function isInstalledLibraryGame(entry: GameLibraryEntry): entry is LibraryGame {
  return entry.installed !== null;
}
export function libraryIdentity(entry: GameLibraryEntry): { appId: string; name: string; store: InstalledGame['store'] } {
  return entry.installed ?? { ...entry.owned, store: entry.owned.store ?? 'steam' };
}
export function libraryGameKey(entry: GameLibraryEntry): string {
  const identity = libraryIdentity(entry);
  return `${identity.store}:${identity.appId}`;
}

/** What the update system wants to say to the user, if anything. `idle` renders nothing.
 *  There is deliberately no error variant - a failed check or download is logged and
 *  otherwise invisible, because an offline device must look completely normal. */
/** Everything an agent or operator needs to explain what the app is doing, written to
 *  `userData/diagnostics-snapshot.json` so it can be read with `cat` over SSH.
 *
 *  WHY THIS EXISTS. On 2026-08-28 two bugs on the Steam Machine (the UI rendering far too small,
 *  and "no controller detected" while a controller was in use) could not be diagnosed remotely at
 *  all. A GUI app launched over SSH into a gamescope session is not displayed; SSH port forwarding
 *  to that device does not work, so the CDP technique was unavailable; `/proc/<pid>/environ` is
 *  unreadable; and the updater's only log sink is a diagnostics endpoint with no token configured.
 *  Every question — what display mode did it resolve? what ui-scale? does the renderer see the
 *  gamepad? — was unanswerable, and two wrong conclusions were published as a result.
 *
 *  So: the app writes down what it believes, and that file is the answer. It is deliberately a
 *  FILE and not a log stream — a snapshot of current state is what a diagnosis needs, and it
 *  cannot fill a disk. */
export interface DiagnosticsSnapshot {
  writtenAt: string;
  app: { version: string; packaged: boolean };
  /** What main detected. `isGameMode` comes from XDG_CURRENT_DESKTOP === 'gamescope', which is
   *  exactly the value that is unreadable from outside the process. */
  platform: {
    os: string;
    isSteamDeck: boolean;
    isGameMode: boolean;
    deviceClass: string;
    screen: { width: number; height: number };
    /** The raw env the detection is derived from, so a wrong answer is traceable to its input. */
    env: { xdgCurrentDesktop?: string; display?: string; waylandDisplay?: string; isAppImage: boolean };
  };
  /** What the RENDERER resolved — the numbers that actually decide how big the UI looks. */
  display: {
    mode: string;
    manualMode: string;
    uiScale: number;
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    /** `.app-root` rendered width / window.innerWidth. 1 = the shell fills the panel (this is
     *  now true by construction, since `.app-root` is unconditionally `width: 100%`). `null`
     *  means it could not be measured (missing element or a zero-width window) — not a
     *  catastrophic reading, which `0` used to be indistinguishable from. This field can no
     *  longer catch the 2026-09-03 TV bug (that class of failure is now structurally
     *  impossible); `rootFontSize` below is what catches its successor. */
    measuredFillRatio: number | null;
    /** `getComputedStyle(document.documentElement).fontSize` — the resolved effect of
     *  `--ui-scale` actually reaching the density tokens (`html { font-size: var(--font-base) }`
     *  in tokens.css). `uiScale` above is the INTENT (a CSS variable App.tsx sets); this is the
     *  EFFECT, and it is the field that goes wrong when a mode's token block doesn't consume the
     *  scale (--ui-scale set on the wrong element, or a mode with no `:root[data-mode="…"]`
     *  block) — a state where `uiScale` and `measuredFillRatio` both still read healthy. A bad
     *  reading looks like `"22px"` at tv/4K when a healthy one is `"44px"`. */
    rootFontSize: string;
  };
  input: {
    modality: string;
    /** Straight from navigator.getGamepads(). If this is empty while a pad is plugged in, the
     *  problem is upstream of our UI and the "no controller" hint is telling the truth. */
    gamepads: { index: number; id: string; connected: boolean }[];
    /** `document.hasFocus()`, re-read on every write — including on the window's `focus`/`blur`
     *  events, not just gamepad connect/resize (see the effect in App.tsx). Measured on a real
     *  Steam Machine (2026-07-30): Chromium only exposes `navigator.getGamepads()` to a focused
     *  document, so an unfocused window shows permanent-null gamepads while the OS feeds a live
     *  pad real input — a `hasFocus` that only captured the launch-time value would misreport
     *  every later focus loss as "no controller", which is exactly the failure that made this
     *  undiagnosable in the first place. */
    hasFocus: boolean;
    /** Count of non-null pads `navigator.getGamepads()` reports right now. Sourced from the same
     *  read as `gamepads.length` above, but kept as its own field so it stays present even if
     *  `gamepads` is ever trimmed down for size. */
    padCount: number;
    /** The on-screen banner's own verdict (`selectHintMessageKind` in
     *  `renderer/input/noControllerHint.ts`), computed here from the SAME inputs so the snapshot
     *  can never disagree with what `NoControllerHint` actually showed the operator. `null` when
     *  the device class doesn't expect a controller in the first place (`expectsController` is
     *  false) — the hint would never be shown, so a value here would be diagnostic noise, not
     *  signal. */
    hintKind: 'unfocused' | 'noPad' | 'silentPad' | 'desktopLayout' | null;
    /** True once any controller input has driven the UI this session — a Chromium-visible pad
     *  OR an evdev-delivered intent (the Game Mode path, where Chromium never sees the pad).
     *  While true, `hintKind` is null: the banner is not on screen, so a classification of it
     *  would describe something the operator cannot see. Added after 0.1.19's snapshot read
     *  `hintKind: noPad` with 50 intents emitted and no banner showing — the classifier was
     *  being reported without the show/hide decision that gates it. */
    everInputSeen: boolean;
  };
  /** The renderer's navigation trail and current focus state — see `NavTrace` in
   *  renderer/input/navTrace.ts for why. Absent only from snapshots written before the renderer
   *  mounted. Read this when the operator reports the selector vanishing: `focus.current`
   *  names what Norigin holds, `focus.exists` says whether any component owns that key,
   *  `focus.ringVisible` whether anything on screen is drawn as selected, and `trail` is the
   *  last NAV_TRACE_CAP presses/route changes with focus sampled before and 350ms after each. */
  nav?: { focus: NavFocusState; trail: NavTraceEntry[] };
  update: { status: UpdateStatus; lastCheck: AppInfo['lastCheck'] };
  /** Observable state of the main-process evdev gamepad reader (main/gamepad/reader.ts).
   *  Optional/absent on non-Linux, where no evdev reader runs at all — `input` above (Chromium's
   *  Gamepad API, read by the renderer) is the only input signal there.
   *
   *  WHY THIS EXISTS (2026-09-04): a real, measured failure on a Steam Machine — main holds open
   *  fds on two emulated Xbox pads, the renderer's modality flips to 'gamepad' exactly once, then
   *  goes silent (`padCount: 0`) with zero gamepad errors logged — has three possible causes that
   *  can't be told apart by reading code: (1) Steam re-grabs the device after we open it, so we
   *  read nothing; (2) our own repeat/dedupe gating in intent-state.ts suppresses emission even
   *  though events are arriving; (3) intents ARE emitted but sent to a stale `activeWebContents`.
   *  These fields discriminate the three: `eventsRead` stuck at 0 points at (1); `eventsRead`
   *  climbing while `intentsEmitted` stays 0 points at (2); `intentsEmitted` climbing while
   *  `input.modality` above never becomes 'gamepad' points at (3). */
  gamepadReader?: GamepadReaderSnapshot;
  /** Observable state of the Steam Input force-apply path (main/steam/force-input.ts): the
   *  `steam://forceinputappid/<AppID>` call that is the universal fix for the SteamOS Game Mode
   *  desktop-layout bug (see `desktopLayout` in noControllerHint.ts's selector comment — that hint
   *  is the fallback for when THIS mechanism fails). `null` when `steamForceInputPlan` found
   *  nothing to do at all (non-Linux, or Steam did not launch us — no `SteamAppId` in env), which
   *  is the expected, non-broken state on every dev machine and on any non-Steam launch. When a
   *  plan exists, `appId` is always populated even before the first fire — `lastFiredAt`/`via`/
   *  `ok`/`count` are what confirm it actually happened on real hardware. */
  steamForceInput: {
    appId: string | null;
    lastFiredAt: number | null;
    via: string | null;
    ok: boolean | null;
    count: number;
  } | null;
  /** Whether developer SSH access is on right now. The only developer field in the snapshot. */
  developerAccess?: boolean;
}

/** See `DiagnosticsSnapshot.gamepadReader` for why this shape exists. Populated by
 *  `GamepadReader.getState()` in main/gamepad/reader.ts. */
export interface GamepadReaderSnapshot {
  /** Devices currently held open (path + the sysfs-reported name it matched on). */
  devices: { path: string; name: string }[];
  /** Total raw evdev events read off any open device since the reader started. Stays 0 if Steam
   *  is grabbing the device out from under us (explanation 1). */
  eventsRead: number;
  /** Total NavIntents actually emitted to subscribers (i.e. actually sent toward the renderer).
   *  If this stays 0 while `eventsRead` climbs, the reader is reading real input but its own
   *  intent-derivation/dedup logic is swallowing all of it (explanation 2) — that pair is the
   *  whole point of tracking both counters separately; see the mutation-check test in
   *  reader.test.ts that confirms they CAN disagree. */
  intentsEmitted: number;
  /** The most recently emitted intent and when (per the injected `now()`), or null if none yet. */
  lastIntent: { intent: NavIntent; at: number } | null;
  /** When the most recent raw evdev event was read (per the injected `now()`), or null if none
   *  yet. */
  lastEventAt: number | null;
  /** Count of logged failures: sysfs enumeration errors, device open failures, parse errors, and
   *  device error events. A device's open failure is only counted once (matching the existing
   *  log-dedup in `logOpenFailureOnce`), not once per rescan attempt. */
  errors: number;
  lastError: { message: string; at: number } | null;
  /** How many hotplug re-enumerations (`GamepadReader.rescan()`) have run, counting the initial
   *  sweep in `start()` and every periodic/manual rescan since. */
  rescans: number;
  lastRescanAt: number | null;
  /** Count of times the stale-hold guard (STALE_HOLD_MS in main/gamepad/intent-state.ts) has
   *  force-released a device's held intent because it went silent mid-press — the fix for a
   *  measured bug where a press with no matching release (device silent, `eventsRead` frozen,
   *  zero errors — consistent with Steam EVIOCGRAB'ing it, though unconfirmed) repeated forever.
   *  Should stay 0 in normal operation; nonzero/climbing here is the evidence this is firing on
   *  real hardware. */
  staleHoldReleases: number;
  /** Count of times an open device's stream ended/closed on its own, with no `error` event at
   *  all — a device vanishing in a way that never surfaces as an error. Distinct from `errors`:
   *  this only counts a graceful-looking stream termination, and a device counted here is dropped
   *  from `devices` so the next hotplug rescan can reopen it. Should stay 0 in normal operation. */
  streamEnds: number;
}

/** What Settings shows about this build. `lastCheck.state` is the only place a FAILED update
 *  check is visible anywhere in the product — see updater/index.ts's LastCheck. */
export interface AppInfo {
  version: string;
  updateStatus: UpdateStatus;
  lastCheck: {
    state: 'never' | 'checking' | 'ok' | 'failed';
    at?: string;
    detail?: string;
  };
}

/** What `installUpdateNow` did. `not-ready`: nothing downloaded, nothing happened. `installing`:
 *  the update is being applied and the app is quitting — `via: 'steam'` means Steam was asked to
 *  relaunch us (we were Steam-launched, so a self-relaunch would come up outside Game Mode with a
 *  dead controller); `via: 'self'` means electron-updater's own relaunch. `failed`: the install
 *  call threw; the app is still running and the update will still apply on quit, exactly as if
 *  the button had never been pressed. */
export type InstallUpdateResult =
  | { kind: 'not-ready' }
  | { kind: 'installing'; via: 'steam' | 'self' }
  | { kind: 'failed'; detail: string };

export type UpdateStatus =
  | { kind: 'idle' }
  /** `progress` is 0–100, absent until electron-updater emits its first `download-progress`
   *  (which can lag the `update-available` that opens this state). */
  | { kind: 'downloading'; version: string; progress?: number }
  | { kind: 'ready'; version: string }
  | { kind: 'just-updated'; version: string }
  /** macOS only: a new version exists but cannot be applied to an unsigned build
   *  (Squirrel.Mac verifies the code signature), so we point at the download page. */
  | { kind: 'available-manual'; version: string };

/** One line of the navigation trail (`DiagnosticsSnapshot.nav.trail`). `focusBefore` is
 *  Norigin's current focus key when the entry was recorded; `focusAfter` is the same read taken
 *  FOCUS_SETTLE_MS later (absent until then), past the library's 300ms auto-restore debounce so
 *  the recorded outcome is the one the operator saw. `ringBefore`/`ringAfter` are whether ANY
 *  `.is-focused` element existed in the DOM at those moments — the visible selector — which is
 *  the read that distinguishes "focus is on an invisible container" from "focus is on a tile". */
export interface NavTraceEntry {
  at: number;
  kind: 'intent' | 'route' | 'recover';
  intent?: NavIntent;
  route?: string;
  /** `recover` entries only: the key the safety net re-entered focus through — a still-existing
   *  current key, or Norigin's ROOT_FOCUS_KEY for the forced-focus path. */
  target?: string;
  focusBefore: string | null;
  ringBefore: boolean;
  focusAfter?: string | null;
  ringAfter?: boolean;
}

/** `DiagnosticsSnapshot.nav.focus` — see NavTraceEntry for the field semantics; `intents` and
 *  `recoveries` are session totals (presses forwarded to Norigin, and presses that found no
 *  visible selector and re-entered focus instead). */
export interface NavFocusState {
  route: string | null;
  current: string | null;
  exists: boolean;
  ringVisible: boolean;
  intents: number;
  recoveries: number;
  /** Registered focusables with no DOM node (a `useFocusable` whose element was not rendered).
   *  Anything above 0 is a bug that will eat D-pad focus; `nodelessSample` names up to five. */
  nodeless: number;
  nodelessSample: string[];
}

export type ActivityKind = 'fix-applied' | 'fix-reverted' | 'install-finished' | 'install-failed' | 'benchmark' | 'repair-needed';
/** One line of the device-local activity history (main/activity-log.ts). gameKey is `store:appId`, except
 *  benchmark entries, which use the benchmark slug (a target is not always a library game). */
export interface ActivityEntry {
  id: string;
  at: string;
  kind: ActivityKind;
  gameKey: string;
  title: string;
  detail?: string;
  recipeId?: string;
}
/** A managed install as the Downloads page shows it (main/jobs.ts). */
export interface JobSummary {
  id: string;
  store: 'gog' | 'epic';
  gameKey: string;
  title: string;
  state: ManagedGameInstall['state'];
  percent?: number;
  writtenBytes?: number;
  totalBytes?: number;
  canCancel: boolean;
  canRetry: boolean;
}
