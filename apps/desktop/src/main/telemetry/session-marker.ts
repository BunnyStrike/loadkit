import { join } from 'node:path';

export function sessionMarkerPath(userData: string): string {
  return join(userData, 'loadkit', 'session.lock');
}

/** null on the install's first run (nothing to judge). A marker left behind means the previous
 *  session never reached before-quit — a crash, a kill, or Game Mode ending the process; the
 *  heartbeat calls all of those "ended without quit" and does not try to tell them apart. */
export function cleanExitFrom(i: { markerExisted: boolean; firstRun: boolean }): boolean | null {
  if (i.firstRun) return null;
  return !i.markerExisted;
}

export function markSessionStart(d: { exists(p: string): boolean; write(p: string, s: string): void }, path: string, sessionId: string): { markerExisted: boolean } {
  let markerExisted = false;
  try {
    markerExisted = d.exists(path);
  } catch {
    markerExisted = false;
  }
  d.write(path, sessionId);
  return { markerExisted };
}

/** On before-quit. Never throws — quitting must not depend on a file. */
export function markSessionEnd(d: { remove(p: string): void }, path: string): void {
  try {
    d.remove(path);
  } catch {
    // already gone, or unwritable: the next start then reads "ended without quit", the honest guess
  }
}
