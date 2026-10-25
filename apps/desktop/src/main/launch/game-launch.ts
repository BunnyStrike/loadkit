import type { InstalledGame, ManualGame } from '../../shared/types';

export type GameLaunch = { ok: true; url: string } | { ok: false; reason: 'unsupported-store' };

/** A protocol URL that launches an installed game via the OS (mode-agnostic). */
export function gameLaunchSpec(installed: Pick<InstalledGame, 'store' | 'appId'>): GameLaunch {
  switch (installed.store) {
    case 'steam':
      return { ok: true, url: `steam://rungameid/${installed.appId}` };
    case 'epic':
      return { ok: true, url: `heroic://launch?appName=${encodeURIComponent(installed.appId)}&runner=legendary` };
    // A mod is not a game. It starts through the mods service (its own page, or a Steam tile's play request), never as a protocol URL.
    case 'mod':
    default:
      return { ok: false, reason: 'unsupported-store' };
  }
}

export type LaunchGameResult = { ok: boolean; reason?: 'unsupported-store' | 'open-failed' };

/** The `loadkit:launchGame` IPC handler's actual logic, factored out (same shape as
 *  steamLaunchSpec/launchExternal in ../steam/launch.ts) so it's unit-testable without an
 *  Electron process: `openExternal` is `shell.openExternal` injected by the caller, not
 *  imported directly, since 'electron' is not loadable in a plain vitest process. An
 *  unsupported store never reaches `openExternal` at all; a rejecting `openExternal` (no OS
 *  handler registered for the protocol, e.g. Heroic not installed) is reported as
 *  'open-failed' rather than throwing out of the IPC call. */
export async function launchGame(
  installed: Pick<InstalledGame, 'store' | 'appId'>,
  openExternal: (url: string) => Promise<void>,
): Promise<LaunchGameResult> {
  const spec = gameLaunchSpec(installed);
  if (!spec.ok) return { ok: false, reason: spec.reason };
  try {
    await openExternal(spec.url);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'open-failed' };
  }
}

export type LaunchManualGameResult = { ok: boolean; reason?: 'not-found' | 'missing-executable' };

export interface LaunchManualGameDeps {
  readManualGames: () => ManualGame[];
  exists: (p: string) => boolean;
  spawn: (
    cmd: string,
    args: string[],
    opts: object,
  ) => { on(e: 'error', cb: (err: unknown) => void): unknown; unref(): void };
}

/** Launches a manually-added game (Task 1's ManualGame): a direct executable, not a protocol
 *  URL, so this can't reuse launchGame's shell.openExternal path — it needs a real spawn. Reuses
 *  the app's existing safe primitive verbatim (installer/appimage.ts's runAppImage): no shell
 *  (`spawn(cmd, args, opts)` with no `shell: true` — that's the injection-safe part, args are
 *  never interpolated into a shell string), detached + stdio:'ignore' + unref so the child
 *  outlives us and we don't hold pipes open. Never throws: an unknown id or a missing executable
 *  is reported as a coded failure (and spawn is never called for either), and a child 'error'
 *  event (e.g. ENOENT surfacing async) is only logged, mirroring runAppImage's own handler. */
export function launchManualGame(manualId: string, deps: LaunchManualGameDeps): LaunchManualGameResult {
  const rec = deps.readManualGames().find((g) => g.id === manualId);
  if (!rec) return { ok: false, reason: 'not-found' };
  if (!deps.exists(rec.exec)) return { ok: false, reason: 'missing-executable' };
  const child = deps.spawn(rec.exec, rec.args ?? [], { detached: true, stdio: 'ignore' });
  child.on('error', (e) => console.error('[loadkit] manual launch failed', e));
  child.unref();
  return { ok: true };
}
