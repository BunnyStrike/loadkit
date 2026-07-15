export type OSPlatform = 'linux' | 'macos' | 'windows';
export type InputModality = 'mouse' | 'keyboard' | 'gamepad' | 'touch';
export type DisplayMode = 'desktop' | 'handheld' | 'tv';
export type NavIntent =
  | 'up' | 'down' | 'left' | 'right'
  | 'confirm' | 'back' | 'altAction' | 'tabPrev' | 'tabNext' | 'menu';
export type GlyphFamily = 'xbox' | 'playstation' | 'nintendo' | 'steamdeck' | 'generic';

export interface PlatformInfo {
  os: OSPlatform;
  isSteamDeck: boolean;
  isGameMode: boolean;
  screen: { width: number; height: number };
}

export interface AppEntry {
  id: string;
  name: string;
  url: string;
  coverUrl: string;
  category: string;
  subCategory?: string;
}

export interface LoadkitApi {
  getCatalog(): Promise<AppEntry[]>;
  getPlatformInfo(): Promise<PlatformInfo>;
}
