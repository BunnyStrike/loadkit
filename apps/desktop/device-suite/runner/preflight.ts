// Checks the device is quiet and ready before the suite touches it. Refusing is cheap and
// harmless (nothing has changed yet); pressing buttons on a device someone is using is not.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS, type RealPad } from './context';
import type { HelperClient, LastButtonResult, ProcFindResult } from './helper-client';
import { clearStaleState } from './stale';
import { execOk, shq, type Ssh } from './ssh';

/** `notes` (only when there are any) say what preflight cleared from an earlier run. */
export type PreflightResult = { ok: true; realPads: RealPad[]; notes?: string[] } | { ok: false; reason: string };

/**
 * The device keeps no record of past real-pad input (Task 1 facts, section 6), so the helper watches the real
 * pads from the moment it starts and preflight waits this long after that before asking. The check therefore
 * covers the last 30 s, not the 5 minutes the spec first asked for.
 */
export const WATCH_MS = 30_000;
/** A real pad pressed this recently means someone may be playing on the device. */
export const RECENT_INPUT_MS = WATCH_MS;

/** What preflight needs to wait out the watch: the runner's clock (a fake one in tests). */
export type WatchClock = { now(): number; sleep(ms: number): Promise<void> };

// Games a run cannot do without; an optional one (Alan Wake Remastered, the web-app kiosk) is not
// listed here, because a scenario that needs it reports `skipped` instead of refusing the run.
/** Shell commands whose exit code says a required game is installed and launchable; the handoff scenarios re-check them. */
export const READY_CHECKS = {
  halflife: `test -f ${shq(`${DEVICE.steamRoot}/steamapps/appmanifest_70.acf`)}`,
  // Loadkit's managed mod installs into Half-Life's folder as `Hunger` (liblist.gam is its marker file).
  theyhunger: `test -f ${shq(`${DEVICE.steamRoot}/steamapps/common/Half-Life/Hunger/liblist.gam`)}`,
  probe: `test -f ${shq(`${DEVICE.helperDir}/probe_game.py`)}`,
} as const;

const REQUIRED_GAMES: { name: string; check: string }[] = [
  { name: 'Half-Life', check: READY_CHECKS.halflife },
  { name: 'They Hunger', check: READY_CHECKS.theyhunger },
  { name: 'the probe game files', check: READY_CHECKS.probe },
];

/** The device's CLOCK_MONOTONIC in ms, the clock `realpads.lastButtonAt` and every other `at` is on. */
async function deviceMonotonicMs(ssh: Ssh): Promise<number> {
  const out = await execOk(ssh, `python3 -c 'import time; print(int(time.monotonic() * 1000))'`);
  return Number(out.trim());
}

export async function preflight(
  h: Pick<HelperClient, 'request'>,
  opts: { force: boolean; ssh: Ssh; outputRoot: string; clock: WatchClock; helperStartedAt: number; onWait?: (ms: number) => void },
): Promise<PreflightResult> {
  const refuse = (reason: string): PreflightResult => ({ ok: false, reason });

  const loadkit = await h.request<ProcFindResult>('proc.find', { pattern: LOADKIT_PROCESS });
  if (loadkit.pids.length > 0) return refuse(`Loadkit is running (pid ${loadkit.pids.join(', ')}); quit it first`);
  const games = await h.request<ProcFindResult>('proc.find', { pattern: GAME_PROCESS });
  if (games.pids.length > 0) return refuse(`a game is running (pid ${games.pids.join(', ')}); quit it first`);

  if ((await opts.ssh.exec(`test -e ${shq(DEVICE.lockFile)}`)).code === 0) {
    return refuse(`another run holds ${DEVICE.lockFile}; remove it if no run is active`);
  }

  const parent = dirname(opts.outputRoot);
  if (!existsSync(parent)) return refuse(`the Build drive folder ${parent} is missing; is the drive mounted?`);
  mkdirSync(opts.outputRoot, { recursive: true });

  for (const game of REQUIRED_GAMES) {
    if ((await opts.ssh.exec(game.check)).code !== 0) return refuse(`required game not installed: ${game.name}`);
  }

  // No run is active (the lock is absent): whatever an earlier run left is stale. Cleared after the refusals above, before the wait.
  const stale = await clearStaleState(opts.ssh);
  if (!stale.ok) return refuse(stale.reason);

  // Last, so every cheap refusal comes before the wait. `--force` skips the wait and the check.
  if (!opts.force) {
    const left = opts.helperStartedAt + WATCH_MS - opts.clock.now();
    if (left > 0) {
      opts.onWait?.(left);
      await opts.clock.sleep(left);
    }
    let at: number | null;
    try {
      ({ at } = await h.request<LastButtonResult>('realpads.lastButtonAt'));
    } catch (e) {
      // The helper answers with an error when it could not read every real controller: "no presses" would then mean nothing.
      return refuse(
        `could not watch the real controllers (${e instanceof Error ? e.message : String(e)}), so there is no telling whether someone is using the device; ` +
          'fix that, or pass --force',
      );
    }
    if (at !== null) {
      const ageMs = (await deviceMonotonicMs(opts.ssh)) - at;
      if (ageMs < RECENT_INPUT_MS) {
        return refuse(
          `a real controller button was pressed ${Math.round(ageMs / 1000)}s ago, so someone may be using the device ` +
            `(the check covers the last ${WATCH_MS / 1000} s, from when the helper started watching); wait, or pass --force`,
        );
      }
    }
  }

  // Also refused under --force: the suite must know which pads are real so it never presses or trusts them.
  try {
    return { ok: true, realPads: await h.request<RealPad[]>('realpads.list'), ...(stale.notes.length > 0 ? { notes: stale.notes } : {}) };
  } catch (e) {
    return refuse(`could not list the real controllers (${e instanceof Error ? e.message : String(e)}); the suite will not run without knowing which pads are real`);
  }
}
