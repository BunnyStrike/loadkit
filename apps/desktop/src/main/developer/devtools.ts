import type { RelaunchTarget } from '../steam/relaunch-target';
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

export interface DevtoolsRelaunchDeps {
  /** How to start again (steam/relaunch-target.ts): through which Steam tile, if any, and with which arguments. Read at the press. */
  target: () => RelaunchTarget;
  scheduleSteam: (appId: string) => boolean;
  releaseLock: () => void;
  /** Start this Loadkit again directly, with the target's arguments and environment. */
  relaunch: (target: RelaunchTarget) => void;
  quit: () => void;
  log: (m: string) => void;
}

/** The DevTools relaunch. Under Steam, a self-relaunch is wrong (steam/relaunch.ts), so Steam is
 *  asked to start us again; otherwise we relaunch ourselves. Either way it ends in `quit()` (NOT
 *  `app.exit`) so before-quit runs and arms the exit killer and watchdog. */
export function createDevtoolsRelaunch(d: DevtoolsRelaunchDeps): () => void {
  return () => {
    const target = d.target();
    if (target.steamAppId !== null) {
      let scheduled = false;
      try { scheduled = d.scheduleSteam(target.steamAppId); } catch { /* fall back below */ }
      if (scheduled) { d.quit(); return; }
      d.log('[loadkit] could not schedule the Steam relaunch for DevTools; relaunching directly');
    }
    d.releaseLock();
    d.relaunch(target);
    d.quit();
  };
}

export type ExecFileSync = (file: string, args: string[], opts: { timeout: number; encoding: 'utf8'; stdio: ['ignore', 'pipe', 'ignore'] }) => string;

/** Pre-ready decision: the switch is applied only if the file calls for it AND the SSH unit is
 *  really still running, so DevTools is never live without access. */
export function startupSwitches(file: DeveloperFile, now: number, execFileSync: ExecFileSync): { switches: [string, string][]; live: boolean } {
  const wanted = devtoolsSwitches(file, now);
  if (wanted.length === 0) return { switches: [], live: false };
  try {
    if (execFileSync('systemctl', ['--user', 'is-active', 'loadkit-dev-ssh'], { timeout: 2000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'active') {
      return { switches: wanted, live: true };
    }
  } catch { /* inactive exits non-zero */ }
  return { switches: [], live: false };
}

/** before-quit: stop the SSH unit unless a DevTools relaunch is keeping it. */
export function onBeforeQuit(service: { stopPairing(): void; keepsUnitOnQuit(): boolean }, ssh: { stop(r: 'quit'): Promise<void> }): void {
  service.stopPairing();
  if (!service.keepsUnitOnQuit()) void ssh.stop('quit');
}

export interface DeveloperStartupDeps {
  readFile: () => DeveloperFile;
  now: () => number;
  execFileSync: ExecFileSync;
  appendSwitch: (name: string, value: string) => void;
  writeFile: (patch: Partial<DeveloperFile>) => void;
  warn: (m: string, err?: unknown) => void;
}

/** The pre-ready step: reads the file once (kept for adoptOrCleanup), applies the DevTools switch
 *  if called for, then clears the one-shot `relaunchKeepUntil`. Called only by the process that
 *  holds the single-instance lock, so a second instance never rewrites developer.json. */
export function runDeveloperStartup(d: DeveloperStartupDeps): { file: DeveloperFile | undefined; live: boolean } {
  try {
    const file = d.readFile();
    const { switches, live } = startupSwitches(file, d.now(), d.execFileSync);
    for (const [name, value] of switches) d.appendSwitch(name, value);
    d.writeFile({ relaunchKeepUntil: undefined, devtools: live });
    return { file, live };
  } catch (err) {
    d.warn('[loadkit] developer startup read failed', err);
    return { file: undefined, live: false };
  }
}
