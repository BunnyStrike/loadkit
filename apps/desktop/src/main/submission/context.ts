import type { DeviceClassSlug } from '../../shared/types';
import type { TipContext } from '../../shared/submission';

export interface TipContextInputs {
  appVersion: string;
  platform: NodeJS.Platform;
  deviceClass: DeviceClassSlug;
  /** Which launcher THE GAME was discovered under - the store slug the scanner produced, one
   *  of `steam`, `epic`, `gog`, `manual`, or `unknown` when the caller named none. Emitted
   *  VERBATIM: an Epic game running through Heroic reports `epic`, not `heroic`, because the
   *  store is what the scanner actually knows and a launcher shell it happens to be started
   *  through is a guess. NOT how Loadkit itself was started - that is machine-scoped and would
   *  make every tip about a non-Steam game wrong. */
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
