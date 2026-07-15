export type OSPlatform = 'linux' | 'win32' | 'darwin' | 'tv';

export type InputModality = 'gamepad' | 'keyboard' | 'touch' | 'voice';

export type DisplayMode = 'ui' | 'fullscreen' | 'windowed';

export type NavIntent = 'launch' | 'settings' | 'search' | 'home' | 'catalog';

export type GlyphFamily = 'symbols' | 'brands' | 'material';

export interface PlatformInfo {
  os: OSPlatform;
  arch: string;
  inputModality: InputModality;
  displayMode: DisplayMode;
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
  platform: () => Promise<PlatformInfo>;
  catalog: {
    list: () => Promise<AppEntry[]>;
    launch: (id: string) => Promise<void>;
  };
}
