import type { DeviceClassSlug } from '../../shared/types';
import type { LastUpdate } from './last-update';

// Mirrors the catalog's own TZ_RE / LOCALE_RE (apps/loadkit-catalog/lib/telemetry-handlers.ts) so
// the desktop never sends what the catalog would reject as malformed - clamp here, not there.
const TZ_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;
const LOCALE_RE = /^[A-Za-z0-9-]{2,16}$/;

export interface Heartbeat {
  installId: string;
  appVersion: string;
  platform: 'linux' | 'darwin' | 'win32';
  deviceClass: string;
  presentation: 'big-picture' | 'desktop';
  cleanExit: boolean | null;
  lastUpdate: { from: string; to: string | null; result: 'ok' | 'failed' } | null;
  timezone: string;
  locale: string;
}

export interface HeartbeatInputs {
  installId: string;
  appVersion: string;
  platform: NodeJS.Platform;
  deviceClass: DeviceClassSlug;
  /** The resolved WindowMode's fullscreen flag (src/main/window.ts). */
  fullscreen: boolean;
  cleanExit: boolean | null;
  lastUpdate: LastUpdate | null;
  timezone: string;
  locale: string;
}

/** Pure. This is the WHOLE payload; the list on the first-run screen and getloadkit.com/privacy
 *  describes exactly these keys. */
export function buildHeartbeat(i: HeartbeatInputs): Heartbeat {
  const platform = i.platform === 'darwin' || i.platform === 'win32' ? i.platform : 'linux';
  const normalizedLocale = i.locale.replace(/_/g, '-');
  return {
    installId: i.installId,
    appVersion: i.appVersion,
    platform,
    deviceClass: i.deviceClass,
    presentation: i.fullscreen ? 'big-picture' : 'desktop',
    cleanExit: i.cleanExit,
    lastUpdate: i.lastUpdate ? { from: i.lastUpdate.from, to: i.lastUpdate.to, result: i.lastUpdate.result } : null,
    timezone: TZ_RE.test(i.timezone) ? i.timezone : 'UTC',
    locale: LOCALE_RE.test(normalizedLocale) ? normalizedLocale : 'en',
  };
}
