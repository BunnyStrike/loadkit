/** The subset of BrowserWindowConstructorOptions this decision produces. */
export type WindowMode =
  | { fullscreen: true }
  | { fullscreen: false; width: number; height: number };

/**
 * Decides fullscreen vs. windowed for the main window, from env alone (no Electron
 * dependency, so this is unit-testable without mocking BrowserWindow).
 *
 * Fullscreen is the default: Loadkit is a couch/TV/handheld launcher, so fullscreen,
 * native-resolution rendering is the intended presentation on every target device.
 * Set LOADKIT_WINDOWED to force a normal 1280x800 window instead, for local development
 * on a desktop OS (e.g. macOS) where being forced fullscreen is unwanted.
 */
export function resolveWindowMode(env: NodeJS.ProcessEnv): WindowMode {
  if (env['LOADKIT_WINDOWED']) return { fullscreen: false, width: 1280, height: 800 };
  return { fullscreen: true };
}
