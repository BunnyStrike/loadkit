export type OSPlatform = 'linux' | 'macos' | 'windows';
export type InputModality = 'mouse' | 'keyboard' | 'gamepad' | 'touch';
export type DisplayMode = 'desktop' | 'handheld' | 'tv';
export type NavIntent =
  | 'up' | 'down' | 'left' | 'right'
  | 'confirm' | 'back' | 'altAction' | 'tabPrev' | 'tabNext' | 'menu';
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
  isSteamDeck: boolean;
  isGameMode: boolean;
  deviceClass: DeviceClassSlug;
  screen: { width: number; height: number };
}

export interface AppEntry {
  id: string;
  name: string;
  url: string;
  coverUrl: string;
  category: string;
  subCategory?: string;
  heroUrl?: string;
  logoUrl?: string;
  runnerType?: 'web' | 'flatpak' | 'appimage' | 'winget' | 'exe' | 'dmg' | 'brew';
  installSource?: string;
  sha256?: string;
}

export interface Session {
  userId: string;
  email: string;
  name?: string;
}

export interface AuthResult {
  ok: boolean;
  error?: string;
  session?: Session;
}

export interface LibraryData {
  favorites: string[];
  recent: { slug: string; at: string }[];
}

export interface LoadkitApi {
  getCatalog(): Promise<AppEntry[]>;
  getPlatformInfo(): Promise<PlatformInfo>;
  getSteamStatus(): Promise<SteamStatus>;
  isAddedToSteam(entry: AppEntry): Promise<boolean>;
  addToSteam(entry: AppEntry): Promise<AddResult>;
  removeFromSteam(entry: AppEntry): Promise<void>;
  launchExternal(entry: AppEntry): Promise<void>;
  installChrome(): Promise<InstallResult>;
  isInstalled(entry: AppEntry): Promise<boolean>;
  installApp(entry: AppEntry): Promise<InstallResult>;
  uninstallApp(entry: AppEntry): Promise<void>;
  launchApp(entry: AppEntry): Promise<void>;
  onInstallProgress(cb: (p: InstallProgress) => void): () => void;
  signIn(email: string, password: string): Promise<AuthResult>;
  signUp(email: string, password: string, name?: string): Promise<AuthResult>;
  signOut(): Promise<void>;
  getSession(): Promise<Session | null>;
  getLibrary(): Promise<LibraryData>;
  toggleFavorite(slug: string, on: boolean): Promise<void>;
  recordLaunch(slug: string): Promise<void>;
}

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

/** A game found by the local Steam disk scan. `installDir` is the absolute install path —
 *  the thing recipes actually need, and the thing a store API cannot tell you. */
export interface InstalledGame {
  appId: string;
  name: string;
  installDir: string;
  libraryPath: string;
}

// Kept in lockstep with apps/loadkit-catalog/lib/game-entry.ts. Separate app, separate
// deploy — deliberately re-declared rather than imported.
export type AssetKind = 'cover-2:3' | 'hero-wide' | 'logo-transparent' | 'icon' | 'background';

export interface StepEntry {
  kind: 'launch-option' | 'config-edit' | 'game-setting' | 'deck-performance-setting'
      | 'artifact' | 'proton-setting' | 'manual';
  note?: string;
  launchOption?: string;
  /** What configFile is relative TO. Windows games under Proton write to the compatdata
   *  prefix, not the install dir, so install-dir-relative alone is not enough. */
  configPathRoot?: 'install-dir' | 'prefix-userprofile' | 'steam-userdata' | 'xdg-config';
  configFile?: string;
  configKey?: string;
  configValue?: string;
  configFormat?: string;
  settingMenuPath?: string;
  settingOption?: string;
  settingValue?: string;
  deckSetting?: string;
  deckValue?: string;
  artifact?: { name: string; originUrl: string; sha256: string; hostedUrl?: string };
  artifactDest?: string;
  protonSetting?: string;
  manualText?: string;
}

export interface RecipeEntry {
  id: string;
  title: string;
  problem: string;
  /** Plain text extracted from the Lexical rich-text fields, paragraphs joined by "\n\n".
   *  caveatsText is REQUIRED product behavior: a recipe must tell the user what it does NOT
   *  fix before they follow it. */
  introText?: string;
  caveatsText?: string;
  steps: StepEntry[];
  appliesTo: DeviceClassSlug[];
  provenance: { url: string; title?: string; supports: string }[];
  verifiedOn: { deviceClass: DeviceClassSlug; date: string; versions?: string; observed: string }[];
}

export interface GameEntry {
  id: string;
  name: string;
  steamAppId?: string;
  epicId?: string;
  gogId?: string;
  summary?: string;
  art: Partial<Record<AssetKind, string>>;
  recipes: RecipeEntry[];
}

/** An installed game joined to its catalog row, if we have one.
 *  `InstalledGame` was already added to this file in Task 3 — do NOT redeclare it. */
export interface LibraryGame {
  installed: InstalledGame;
  game: GameEntry | null;
  applicableRecipes: RecipeEntry[];
}
