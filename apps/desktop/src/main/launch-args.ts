import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';

/**
 * What Loadkit was asked to do on its command line, other than start. Today that is one thing: a Steam tile for a mod
 * runs `Loadkit-x86_64.AppImage --play-mod=<id>`, and Loadkit should open that mod's page and press Play through the
 * usual checks. Only a catalog mod id is accepted, so nothing on the command line can name a path or a command.
 * A start like that never relaunches through the mod's tile, nor passes `--play-mod` on (steam/relaunch-target.ts).
 */
export function parseLaunchArgs(argv: string[]): { playMod?: string } {
  // The resident Steam-changes process shares this command line's shape and must never act on it.
  if (argv.some((a) => a.startsWith('--steam-changes='))) return {};
  for (const arg of argv) {
    const id = arg.startsWith('--play-mod=') ? arg.slice('--play-mod='.length) : undefined;
    if (id !== undefined && MOD_ID_PATTERN.test(id)) return { playMod: id };
  }
  return {};
}

export interface PlayRequestRouter {
  /** Ask for a mod to be played. Held until the renderer is listening, then delivered exactly once. */
  request(modId: string): void;
  /** The renderer is listening (it says so after subscribing, so nothing sent before is lost). */
  rendererReady(): void;
  /** The renderer is not listening (a new window, a reload, or a crashed renderer): hold requests until it says it is ready again. */
  rendererGone(): void;
  /** Bring the existing window forward without asking for anything. */
  focus(): void;
}
/** Where play requests go. Kept apart from Electron so "held until ready, delivered once, never a new window" can be tested. */
export function createPlayRequestRouter(deps: { send(modId: string): void; focus(): void }): PlayRequestRouter {
  let ready = false;
  let queued: string[] = [];
  return {
    request(modId) {
      deps.focus();
      if (ready) deps.send(modId);
      else queued.push(modId);
    },
    rendererReady() {
      ready = true;
      const waiting = queued;
      queued = [];
      for (const id of waiting) deps.send(id);
    },
    rendererGone() {
      ready = false;
    },
    focus: () => deps.focus(),
  };
}

/** A second Loadkit started while this one runs (Steam's tile does this): it quits, and this one brings its window forward
 *  and, when asked to play a mod, routes that. It never makes a window. */
export function attachSecondInstance(app: { on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown }, router: PlayRequestRouter): void {
  app.on('second-instance', (_event, argv) => {
    const { playMod } = parseLaunchArgs(argv);
    if (playMod) router.request(playMod);
    else router.focus();
  });
}
