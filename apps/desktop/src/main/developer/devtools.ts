import type { DeveloperFile } from './store';

export const DEVTOOLS_PORT = 9222;

/** Chromium switches to apply BEFORE `app.whenReady`. Only the DevTools relaunch (the file has
 *  `devtools` and an unexpired `relaunchKeepUntil`) ever yields one; an ordinary start yields none,
 *  so DevTools never outlives developer access across a normal quit. Deliberately no
 *  `remote-debugging-address`: Chromium's default is 127.0.0.1, reached over the SSH tunnel. */
export function devtoolsSwitches(file: DeveloperFile, now: number): [string, string][] {
  return file.devtools && (file.relaunchKeepUntil ?? 0) > now ? [['remote-debugging-port', String(DEVTOOLS_PORT)]] : [];
}

/** What the person runs on their computer to reach DevTools over the existing SSH access. */
export const tunnelCommand = (user: string, address: string): string =>
  `ssh -p 2222 -L ${DEVTOOLS_PORT}:127.0.0.1:${DEVTOOLS_PORT} ${user}@${address}`;

/** The only developer field the diagnostics snapshot carries. */
export const diagnosticsDeveloperFields = (accessOn: boolean): { developerAccess: boolean } => ({ developerAccess: accessOn });
