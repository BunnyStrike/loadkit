// When the controller belongs to a game rather than to Loadkit. The evdev reader (index.ts) reads every pad
// node itself, so unlike Chromium's Gamepad API it keeps hearing presses after a game takes the screen.
// Measured on the Steam Machine (2026-10-27): with They Hunger in front, the d-pad moved Loadkit's hidden
// selection and every A pressed it: one website opened and 14 launches of Half-Life that Steam refused
// (AppError_16, already running). Kept free of Electron and child_process so it is unit-testable.

/** What a gamescope root's `xprop -root GAMESCOPE_FOCUSED_WINDOW GAMESCOPE_FOCUSABLE_WINDOWS` says about
 *  `pid`: true when the window in front is one of its own, false when it is anyone else's (a window not
 *  listed yet, e.g. a game still opening, is not Loadkit's), null when this is not gamescope's root.
 *  FOCUSABLE_WINDOWS is a flat list of (window, app id, pid) triples. Gamescope gives a game Loadkit started
 *  itself Loadkit's own app id, so the pid, not the app id, tells them apart. */
export function gamescopeFront(xprop: string, pid: number): boolean | null {
  const focused = /^GAMESCOPE_FOCUSED_WINDOW\(CARDINAL\) = (\d+)$/m.exec(xprop)?.[1];
  if (focused === undefined) return null;
  const list = /^GAMESCOPE_FOCUSABLE_WINDOWS\(CARDINAL\) = ([\d, ]+)$/m.exec(xprop)?.[1].split(',').map((n) => n.trim()) ?? [];
  for (let i = 0; i + 2 < list.length; i += 3) {
    if (list[i] === focused) return list[i + 2] === String(pid);
  }
  return false;
}

/** Reads gamescope's focus from the first of `displays` whose root carries it, and keeps asking that one.
 *  Gamescope publishes it on its first Xwayland (:0) while Loadkit itself may draw on another (:1, measured). */
export function readGamescopeFront(d: { displays: readonly string[]; xprop: (display: string) => Promise<string>; pid: number }) {
  let known: string | undefined;
  return async (): Promise<boolean | null> => {
    for (const display of known ? [known] : d.displays) {
      const seen = gamescopeFront(await d.xprop(display).catch(() => ''), d.pid);
      if (seen !== null) {
        known = display;
        return seen;
      }
    }
    known = undefined;
    return null;
  };
}

export interface GameGateDeps {
  /** A Steam game, or one Loadkit started itself, is running. */
  gameRunning(): Promise<boolean>;
  /** Loadkit's window is the one in front, by the compositor; null when it cannot say. */
  loadkitInFront(): Promise<boolean | null>;
  /** Electron's own focus, for when the compositor cannot say (a desktop session). */
  windowFocused(): boolean;
}

/** Holds presses only while a game runs AND something else is in front: with the game in the background
 *  and Loadkit back in front, the pad is Loadkit's again. A failed check never holds presses: a pad that
 *  wrongly stops working in Loadkit is worse than the old leak. `refresh` is polled; one check at a time. */
export function createGameGate(deps: GameGateDeps) {
  let suspended = false;
  let checking = false;
  return {
    suspended: () => suspended,
    async refresh(): Promise<void> {
      if (checking) return;
      checking = true;
      try {
        if (!(await deps.gameRunning().catch(() => false))) {
          suspended = false;
          return;
        }
        const front = await deps.loadkitInFront().catch(() => null);
        suspended = !(front ?? deps.windowFocused());
      } finally {
        checking = false;
      }
    },
  };
}
