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
