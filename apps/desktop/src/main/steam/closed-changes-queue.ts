import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { STEAM_CHANGE_COPY } from '../../shared/mods';
import {
  applyAll, backupDir, changesDir, changeSchema, fsOf, isRunning, isVersionedAppImage, problemWith, Refusal, restoreAll, revive, stage,
  type ClosedChangeContext, type Plan, type QueueResult, type SteamChange,
} from './closed-changes';
import { findSteamOnPath, startDetached, type SpawnDeps } from './closed-changes-run';
import { envSetenvArgs, steamRunGameUrl, type RelaunchChild } from './relaunch';
import { LAUNCH_TILE_ENV } from './relaunch-target';

/**
 * Asking for a change to Steam's files. Steam closed: it is made right here (backup, apply, verify, restore on failure). Steam
 * running: the change is queued for the resident process in closed-changes-run.ts, which restarts Steam to make it.
 */

export interface QueueContext extends ClosedChangeContext {
  platform: NodeJS.Platform;
  /** $APPIMAGE: the stable path the resident process starts again (and the tiles point at). */
  appImage: string | undefined;
  /** The Steam app id the resident process relaunches Loadkit through (steam/relaunch-target.ts decides it; for a start from a
   *  mod's tile it is Loadkit's own tile, never the mod's), or undefined to start the AppImage directly. `env` is that target's
   *  environment too. */
  steamAppId: string | undefined;
  pid: number;
  env: Record<string, string | undefined>;
  /** The person agreed to restart Steam. Without it a running Steam is never touched. */
  allowRestart: boolean;
  findSteam?: () => string | null;
  spawn?: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Plain words for why restarting Steam cannot work here, or null when it can. Checked before anyone is asked to agree to it. */
export function restartBlockedReason(c: { platform: NodeJS.Platform; appImage: string | undefined; env: Record<string, string | undefined>; findSteam?: () => string | null }): string | null {
  if (c.platform !== 'linux') return 'Loadkit can only restart Steam for this on Linux. Close Steam and try again.';
  const appImage = c.appImage?.trim();
  if (!appImage) return 'Loadkit can only restart Steam for this when it runs as its AppImage. Close Steam and try again.';
  if (isVersionedAppImage(appImage))
    return 'Loadkit is running from a file named with its version, so it cannot start itself again after Steam restarts. Rename the file to Loadkit-x86_64.AppImage, or close Steam and try again.';
  if (!(c.findSteam ?? (() => findSteamOnPath(c.env)))()) return 'Loadkit could not find the steam command, so it cannot restart Steam. Close Steam and try again.';
  return null;
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export interface WrapperParams {
  appImage: string;
  changeFile: string;
  pid: number;
  resultFile: string;
  steamBin: string;
  /** steam://rungameid/… when Steam launched Loadkit; null to start the AppImage directly. */
  relaunchUrl: string | null;
  /** The Steam app id the resident process relaunches through (steam/relaunch-target.ts), or null. Pinned for it here, so a shell
   *  that inherited a mod tile's `SteamAppId` (the detached-shell fallback) cannot hand it that tile. */
  steamAppId: string | null;
  setenvArgs: string[];
  unitSuffix: string;
  /** Where the originals are (or would be): named in the result left when the process dies. */
  backupDir: string;
  steamProcess?: string;
  relaunchWaitSeconds?: number;
}
/** The shell around the resident process. All it adds: if the process ends without leaving a result (it could not start, refused
 *  the file, crashed), leave a neutral one that claims nothing and start Loadkit again exactly as the process would have, so the
 *  next Loadkit always has something to say and the person is never left on a black screen. It relaunches only then. */
export function steamChangesWrapper(p: WrapperParams): string {
  const neutral = JSON.stringify({ ok: false, reason: STEAM_CHANGE_COPY.unfinished(p.backupDir) });
  const steam = (p.steamProcess ?? 'steam').replace(/[^A-Za-z0-9._-]/g, '');
  const suffix = p.unitSuffix.replace(/[^A-Za-z0-9._-]/g, '') || 'x';
  const wait = Math.max(0, Math.floor(p.relaunchWaitSeconds ?? 30));
  const relaunch = p.relaunchUrl
    ? `n=0; while ! pgrep -x ${steam} >/dev/null 2>&1 && [ "$n" -lt ${wait} ]; do sleep 1; n=$((n+1)); done; exec "$STEAM" -ifrunning ${shq(p.relaunchUrl)}`
    : `systemd-run --user --collect --quiet --unit=loadkit-relaunch-${suffix} ${p.setenvArgs.map(shq).join(' ')} "$APP" 2>/dev/null || { setsid "$APP" >/dev/null 2>&1 & }`;
  const tileIds = LAUNCH_TILE_ENV.join(' ');
  return [
    `APP=${shq(p.appImage)}; FILE=${shq(p.changeFile)}; RES=${shq(p.resultFile)}; STEAM=${shq(p.steamBin)}`,
    p.steamAppId && /^\d{1,10}$/.test(p.steamAppId) ? `unset ${tileIds}; export SteamAppId=${p.steamAppId}` : `unset ${tileIds}`,
    `"$APP" --steam-changes=run "$FILE" ${Math.floor(p.pid)}`,
    `if [ ! -e "$RES" ]; then printf '%s' ${shq(neutral)} > "$RES"; ${relaunch}; fi`,
  ].join('\n');
}

/** Steam closed: backup, apply, verify, restore on failure, right now. */
async function changeNow(changes: SteamChange[], ctx: ClosedChangeContext): Promise<QueueResult> {
  const plan: Plan = { id: (ctx.newId ?? randomUUID)(), root: ctx.steamRoot!, changes };
  let problem: string | null;
  try {
    await applyAll(plan, ctx);
    problem = await problemWith(plan, ctx);
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    problem = e instanceof Error ? e.message : 'unknown error';
  }
  if (!problem) return { ok: true, restarting: false };
  try {
    await restoreAll(plan, ctx);
  } catch {
    return { ok: false, reason: STEAM_CHANGE_COPY.unrestored(backupDir(ctx, plan.id)) };
  }
  return { ok: false, reason: STEAM_CHANGE_COPY.failure };
}

async function startHelper(wrapper: string, setenvArgs: string[], ctx: QueueContext): Promise<boolean> {
  const deps: SpawnDeps = { spawn: ctx.spawn, sleep: ctx.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))) };
  return startDetached([
    ['systemd-run', ['--user', '--collect', '--quiet', '--unit=loadkit-steam-changes', ...setenvArgs, '/bin/sh', '-c', wrapper]],
    ['sh', ['-c', wrapper]],
  ], deps);
}

/**
 * Makes the given changes to Steam's files. Steam closed: done in place (`restarting: false`). Steam running: only with
 * `allowRestart`; the change is queued and the resident process started, and the caller must then quit Loadkit
 * (`restarting: true`), which that process waits for. Nothing is written unless every precondition holds.
 */
export async function queueSteamChanges(changes: SteamChange[], ctx: QueueContext): Promise<QueueResult> {
  // Through JSON first: that is what the resident process will read (a Date becomes its ISO text and is revived there).
  const wire = z.array(changeSchema).min(1).max(32).safeParse(JSON.parse(JSON.stringify(changes)));
  if (!wire.success) return { ok: false, reason: 'Loadkit was asked for an invalid Steam change.' };
  if (!ctx.steamRoot) return { ok: false, reason: 'Steam could not be found. Choose its folder.' };
  const clean = wire.data.map(revive);
  if (!(await isRunning(ctx))) return changeNow(clean, ctx);

  const blocked = restartBlockedReason(ctx);
  if (blocked) return { ok: false, reason: blocked };
  const appImage = ctx.appImage!.trim();
  const plan: Plan = { id: (ctx.newId ?? randomUUID)(), root: ctx.steamRoot, changes: clean };
  try {
    await stage(plan, ctx); // refuse now, not after Steam has been restarted for nothing
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    return { ok: false, reason: 'Steam’s files could not be read.' };
  }
  if (!ctx.allowRestart) return { ok: false, needsRestart: true, reason: STEAM_CHANGE_COPY.confirm };

  const fs = fsOf(ctx), file = join(changesDir(ctx), `${plan.id}.json`);
  const setenvArgs = envSetenvArgs(ctx.env);
  const wrapper = steamChangesWrapper({
    appImage, changeFile: file, pid: ctx.pid, resultFile: join(changesDir(ctx), `${plan.id}.result.json`), steamBin: (ctx.findSteam ?? (() => findSteamOnPath(ctx.env)))()!,
    relaunchUrl: ctx.steamAppId ? steamRunGameUrl(ctx.steamAppId) : null, steamAppId: ctx.steamAppId ?? null, setenvArgs, unitSuffix: String((ctx.now ?? Date.now)()), backupDir: backupDir(ctx, plan.id),
  });
  try {
    await fs.write(file, Buffer.from(JSON.stringify({ version: 1, id: plan.id, steamRoot: ctx.steamRoot, changes: wire.data })));
  } catch {
    return { ok: false, reason: 'Loadkit could not save the Steam change.' };
  }
  if (await startHelper(wrapper, setenvArgs, ctx)) return { ok: true, restarting: true };
  await fs.remove(file).catch(() => undefined);
  return { ok: false, reason: 'Loadkit could not start the helper that restarts Steam. Close Steam and try again.' };
}
