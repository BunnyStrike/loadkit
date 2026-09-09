import type { DeviceClassSlug } from '../../shared/types';
import type { TipContext } from '../../shared/submission';

export interface TipContextInputs {
  appVersion: string;
  platform: NodeJS.Platform;
  deviceClass: DeviceClassSlug;
  /** Which launcher the game was discovered under: steam, heroic, lutris, prism. */
  launcher: string;
  /** The resolved WindowMode's fullscreen flag (src/main/window.ts). */
  fullscreen: boolean;
}

/** Pure. This is the WHOLE context; the panel's disclosure block and getloadkit.com/privacy
 *  describe exactly these keys, and the catalog REFUSES an unknown one rather than dropping it.
 *  Never add a path here. */
export function buildTipContext(i: TipContextInputs): TipContext {
  const platform = i.platform === 'darwin' || i.platform === 'win32' ? i.platform : 'linux';
  return {
    appVersion: i.appVersion,
    platform,
    deviceClass: i.deviceClass,
    launcher: i.launcher,
    presentation: i.fullscreen ? 'big-picture' : 'desktop',
  };
}
