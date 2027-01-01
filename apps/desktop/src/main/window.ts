import type { DeviceClassSlug, PlatformInfo, Presentation } from '../shared/types';
import type { WindowSize } from './window-size-store';

export type { Presentation };

/** The subset of BrowserWindowConstructorOptions this decision produces. */
export type WindowMode =
  | { fullscreen: true }
  | { fullscreen: false; width: number; height: number; minWidth: number; minHeight: number };

const WINDOWED_MODE = { fullscreen: false as const, width: 1280, height: 800, minWidth: 960, minHeight: 640 };

/** The windowed mode, opened at a remembered size when there is one. The minimums are NOT
 *  negotiable by a saved value — `window-size-store` already refuses to hand back anything under
 *  them, and keeping them here means a future caller can't widen that hole. */
function windowed(savedSize?: WindowSize | null) {
  return savedSize
    ? { ...WINDOWED_MODE, width: savedSize.width, height: savedSize.height }
    : WINDOWED_MODE;
}

/** Device classes where a controller is the ONLY realistic input — a couch/handheld unit, as
 *  opposed to `generic-desktop`/`generic-linux`/`bazzite-desktop` run outside Game Mode, where
 *  keyboard+mouse is the expected setup.
 *
 *  This DUPLICATES `CONTROLLER_ONLY_DEVICE_CLASSES`/`expectsController` in
 *  `../renderer/input/noControllerHint.ts` rather than importing it: that module lives under
 *  `src/renderer`, which is outside tsconfig.node.json's `include` (main/preload/shared only) and
 *  has no `@shared/*` path alias configured for the node program — importing it here would fail
 *  main's typecheck even though the predicate itself is pure and renderer-free. If the two ever
 *  drift, `window.test.ts`'s Game-Mode/device-class cases and `noControllerHint.test.ts`'s own
 *  cases are the tripwire. */
const CONTROLLER_ONLY_DEVICE_CLASSES: ReadonlySet<DeviceClassSlug> = new Set([
  'steamdeck-lcd', 'steamdeck-oled', 'steam-machine',
]);

function expectsControllerLike(platform: PlatformInfo): boolean {
  return platform.isGameMode || CONTROLLER_ONLY_DEVICE_CLASSES.has(platform.deviceClass);
}

/**
 * Decides fullscreen vs. windowed for the main window from platform detection plus a persisted
 * manual override — no Electron dependency, so this is unit-testable without mocking
 * BrowserWindow.
 *
 * Precedence, highest first:
 *   1. `LOADKIT_WINDOWED` env — the existing dev escape hatch (force windowed regardless of
 *      anything else, e.g. local macOS dev where fullscreen is disruptive).
 *   2. `override === 'big-picture' | 'desktop'` — the user's explicit, persisted choice.
 *   3. `override === 'auto'` — falls through to `expectsControllerLike(platform)`: Game Mode or
 *      a couch/handheld device class (Steam Deck, Steam Machine) gets fullscreen big-picture; a
 *      plain desktop gets a real resizable window.
 *
 * Orthogonal to all of that: whenever the answer is WINDOWED, `savedSize` decides how big. It
 * cannot change fullscreen-vs-windowed, only the dimensions of a window that was going to open
 * anyway.
 */
export function resolveWindowMode(input: {
  env: NodeJS.ProcessEnv;
  platform: PlatformInfo;
  override: Presentation;
  /** The size this install last used windowed, from `window-size-store`. Applies to every
   *  windowed outcome and to none of the fullscreen ones — a fullscreen window has no
   *  width/height to carry, and a couch device must never inherit a desktop's leftover size. */
  savedSize?: WindowSize | null;
}): WindowMode {
  const { env, platform, override, savedSize } = input;
  if (env['LOADKIT_WINDOWED']) return windowed(savedSize);
  if (override === 'big-picture') return { fullscreen: true };
  if (override === 'desktop') return windowed(savedSize);
  return expectsControllerLike(platform) ? { fullscreen: true } : windowed(savedSize);
}

/** How to create the window so that it really stays hidden until it is shown (first-show.ts).
 *  - X11, Game Mode included: Electron puts a window on screen as soon as it is made full screen, `show: false` or not.
 *    So it starts at the display's size and goes full screen when it is shown.
 *  - Native Wayland: not hidden at all. Electron may never paint a window that starts hidden there, and showing it
 *    later can leave it frozen at about one frame a second.
 *  - Elsewhere the mode is used as it is. */
export function hiddenStart(mode: WindowMode, system: 'x11' | 'wayland' | 'other', display: WindowSize) {
  return mode.fullscreen && system === 'x11'
    ? { options: { show: false, fullscreen: false, width: display.width, height: display.height }, fullscreenOnShow: true }
    : { options: { show: system === 'wayland', ...mode }, fullscreenOnShow: false };
}
