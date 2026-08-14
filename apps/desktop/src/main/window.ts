import type { DeviceClassSlug, PlatformInfo, Presentation } from '../shared/types';

export type { Presentation };

/** The subset of BrowserWindowConstructorOptions this decision produces. */
export type WindowMode =
  | { fullscreen: true }
  | { fullscreen: false; width: number; height: number; minWidth: number; minHeight: number };

const WINDOWED_MODE = { fullscreen: false as const, width: 1280, height: 800, minWidth: 960, minHeight: 640 };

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
 */
export function resolveWindowMode(input: {
  env: NodeJS.ProcessEnv;
  platform: PlatformInfo;
  override: Presentation;
}): WindowMode {
  const { env, platform, override } = input;
  if (env['LOADKIT_WINDOWED']) return WINDOWED_MODE;
  if (override === 'big-picture') return { fullscreen: true };
  if (override === 'desktop') return WINDOWED_MODE;
  return expectsControllerLike(platform) ? { fullscreen: true } : WINDOWED_MODE;
}
