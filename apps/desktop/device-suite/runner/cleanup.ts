// Puts the device back the way the run found it, from the Mac. These are the same steps the
// helper's watchdog runs when the runner dies, so a normal end and a crash leave the same device.
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS } from './context';
import type { HelperClient, ProcFindResult, RestorePlan } from './helper-client';
import { removeManualGame } from './manual-games';
import { execOk, shq, type Ssh } from './ssh';

export type CleanupStep = { name: string; ok: boolean; error?: string };
export type CleanupResult = { ok: boolean; steps: CleanupStep[] };

const TERM_WAIT_MS = 5000;

/** Quits whatever matches `pattern`: SIGTERM first, SIGKILL if it is still there after a few seconds. */
async function stopAll(h: Pick<HelperClient, 'request'>, pattern: string): Promise<void> {
  const { pids } = await h.request<ProcFindResult>('proc.find', { pattern });
  for (const pid of pids) {
    await h.request('proc.kill', { pid, signal: 'SIGTERM' });
    try {
      await h.request('proc.exited', { pid, timeoutMs: TERM_WAIT_MS }, TERM_WAIT_MS + 2000);
    } catch {
      await h.request('proc.kill', { pid, signal: 'SIGKILL' });
      try {
        await h.request('proc.exited', { pid, timeoutMs: TERM_WAIT_MS }, TERM_WAIT_MS + 2000);
      } catch {
        throw new Error(`pid ${pid} did not exit after SIGKILL`);
      }
    }
  }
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
      steps.push({ name, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  await step('stop-processes', async () => {
    await stopAll(h, LOADKIT_PROCESS);
    await stopAll(h, GAME_PROCESS);
  });
  await step('restore-app-link', () => execOk(ssh, `ln -sfn ${shq(plan.linkTarget)} ${shq(DEVICE.appLink)}`));
  await step('remove-flag-file', () => execOk(ssh, `rm -f ${shq(plan.flagFile)}`));
  await step('remove-probe-game', () => removeManualGame(ssh, plan.manualGamesFile, plan.probeGameId));

  if (steps.every((s) => s.ok)) {
    await step('disarm-watchdog', () => h.request('watchdog.disarm'));
    await step('remove-lock', () => execOk(ssh, `rm -f ${shq(plan.lockFile)}`));
  } else {
    steps.push({ name: 'disarm-watchdog', ok: false, error: 'kept armed: a restore failed, so the helper retries when it closes' });
    steps.push({ name: 'remove-lock', ok: false, error: 'kept: a restore failed, so the next run is refused until the device is checked' });
  }
  return { ok: steps.every((s) => s.ok), steps };
}
