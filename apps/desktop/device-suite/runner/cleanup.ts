// Puts the device back the way the run found it, from the Mac. These are the same steps, in the same
// order, as the helper's watchdog runs when the runner dies, so a normal end and a crash leave the same
// device (../restore-steps.json lists them and a test on each side pins the names).
import { posix } from 'node:path';
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS } from './context';
import type { HelperClient, ProcFindResult, RestorePlan } from './helper-client';
import { removeManualGame } from './manual-games';
import { execOk, shq, type Ssh } from './ssh';

export type CleanupStep = { name: string; ok: boolean; error?: string };
export type CleanupResult = { ok: boolean; steps: CleanupStep[] };

const TERM_WAIT_MS = 5000;
export const STEAM_INPUT_RELEASE_URL = 'steam://forceinputappid/0';

/** A suite build as the install names it, directly under ~/Applications: the only kind of file cleanup ever deletes (the helper's watchdog pins the same). */
const SUITE_APPIMAGE = /^Loadkit-[^/]+-suite-[0-9a-f]{12}\.AppImage$/;
export const isSuiteAppImage = (path: string): boolean =>
  posix.normalize(path) === path && posix.dirname(path) === DEVICE.applicationsDir && SUITE_APPIMAGE.test(posix.basename(path));

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Quits one process: SIGTERM, then SIGKILL if it is still there after a few seconds. A process that is already gone counts as stopped. */
async function stopPid(h: Pick<HelperClient, 'request'>, pattern: string, pid: number): Promise<void> {
  const gone = async () => !(await h.request<ProcFindResult>('proc.find', { pattern })).pids.includes(pid);
  // A signal to a process that died a moment ago (an Electron child going down with its parent) fails; that is fine.
  const signal = async (name: 'SIGTERM' | 'SIGKILL') => {
    try {
      await h.request('proc.kill', { pid, signal: name });
    } catch (e) {
      if (!(await gone().catch(() => false))) throw e;
    }
  };
  const stopped = async () => {
    try {
      await h.request('proc.exited', { pid, timeoutMs: TERM_WAIT_MS }, TERM_WAIT_MS + 2000);
      return true;
    } catch {
      return gone().catch(() => false);
    }
  };
  await signal('SIGTERM');
  if (await stopped()) return;
  await signal('SIGKILL');
  if (!(await stopped())) throw new Error(`pid ${pid} did not exit after SIGKILL`);
}

/** Stops everything matching each pattern. Every pid and every pattern is tried; the failures are reported together. */
export async function stopAll(h: Pick<HelperClient, 'request'>, patterns: string[]): Promise<void> {
  const failures: string[] = [];
  for (const pattern of patterns) {
    try {
      const { pids } = await h.request<ProcFindResult>('proc.find', { pattern });
      for (const pid of pids) {
        try {
          await stopPid(h, pattern, pid);
        } catch (e) {
          failures.push(messageOf(e));
        }
      }
    } catch (e) {
      failures.push(messageOf(e));
    }
  }
  if (failures.length > 0) throw new Error(failures.join('; '));
}

/**
 * Never throws; every step runs and is reported. The watchdog is disarmed and the lock released only
 * when everything else was restored: after a failed restore the lock keeps the next run out, and the
 * armed watchdog gets another go when the helper closes.
 */
export async function cleanup(h: Pick<HelperClient, 'request'>, ssh: Ssh, plan: RestorePlan): Promise<CleanupResult> {
  const steps: CleanupStep[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      steps.push({ name, ok: true });
    } catch (e) {
      steps.push({ name, ok: false, error: messageOf(e) });
    }
  };

  await step('stop-processes', () => stopAll(h, [LOADKIT_PROCESS, GAME_PROCESS]));
  // Loadkit pins Steam Input to itself; a Loadkit that died without letting go leaves the pin (what Loadkit sends on a clean quit).
  await step('release-steam-input', () => h.request('steam.url', { url: STEAM_INPUT_RELEASE_URL }));
  await step('unplug-fake-pads', () => h.request('pad.unplugAll'));
  await step('remove-no-launch-file', () => execOk(ssh, `rm -f ${shq(plan.noLaunchFile)}`));
  await step('remove-flag-file', () => execOk(ssh, `rm -f ${shq(plan.flagFile)}`));
  await step('remove-probe-game', () => removeManualGame(ssh, plan.manualGamesFile, plan.probeGameId));
  // The link first; the record of its original target and the suite build this run installed only once it is back.
  await step('restore-app-link', async () => {
    await execOk(ssh, `ln -sfn ${shq(plan.linkTarget)} ${shq(DEVICE.appLink)}`);
    await execOk(ssh, `rm -f ${shq(DEVICE.linkRecord)}`);
    if (plan.installedPath !== undefined && isSuiteAppImage(plan.installedPath)) await execOk(ssh, `rm -f ${shq(plan.installedPath)}`);
  });

  if (steps.every((s) => s.ok)) {
    await step('disarm-watchdog', () => h.request('watchdog.disarm'));
    await step('remove-lock', () => execOk(ssh, `rm -f ${shq(plan.lockFile)}`));
  } else {
    steps.push({ name: 'disarm-watchdog', ok: false, error: 'kept armed: a restore failed, so the helper retries when it closes' });
    steps.push({ name: 'remove-lock', ok: false, error: 'kept: a restore failed, so the next run is refused until the device is checked' });
  }
  return { ok: steps.every((s) => s.ok), steps };
}
