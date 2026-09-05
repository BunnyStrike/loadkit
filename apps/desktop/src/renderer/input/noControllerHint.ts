import type { DeviceClassSlug, PlatformInfo } from '@shared/types';

/** Device classes where a controller is the ONLY realistic input — a couch/handheld unit,
 *  as opposed to `generic-desktop`/`generic-linux`/`bazzite-desktop` run outside Game Mode,
 *  where keyboard+mouse is the expected setup. */
const CONTROLLER_ONLY_DEVICE_CLASSES: ReadonlySet<DeviceClassSlug> = new Set([
  'steamdeck-lcd', 'steamdeck-oled', 'steam-machine',
]);

/** True when a controller is plausibly the primary input for this session: Steam Game Mode
 *  (any device — this is what a non-Steam-shortcut launch under `gamescope` reports), or a
 *  couch/handheld device class detected outright. A plain desktop must NOT match here, or the
 *  hint becomes always-on noise for the keyboard+mouse case it was never meant for. */
export function expectsController(platform: PlatformInfo): boolean {
  return platform.isGameMode || CONTROLLER_ONLY_DEVICE_CLASSES.has(platform.deviceClass);
}

/**
 * Pure decision for the "no controller input" hint — kept separate from the component so the
 * trigger matrix (the risky part: a warning that never fires, or one that never stops firing)
 * is testable without React/timers plumbing.
 *
 * Gates on `everInputSeen`, not mere pad *presence*. A Steam Machine measurement showed a case
 * where a pad was correctly connected and visible the whole time yet never drove the UI — so
 * "a gamepad object exists" is not proof the bug is absent. `everInputSeen` must be sticky true
 * once ANY pad has produced a real, mapped intent this session (see GamepadPoller.getStatus()'s
 * `hasInput`), which is the only honest "the controller actually works" signal.
 * `pastGrace` gates a normal, untouched-controller startup from flashing the hint immediately.
 */
export function shouldShowNoControllerHint(input: {
  platform: PlatformInfo;
  everInputSeen: boolean;
  pastGrace: boolean;
}): boolean {
  return expectsController(input.platform) && !input.everInputSeen && input.pastGrace;
}

/** Which of the four on-screen diagnostic messages applies. */
export type HintMessageKind = 'unfocused' | 'noPad' | 'silentPad' | 'desktopLayout';

/**
 * Picks the message variant from the facts that matter: whether the DOCUMENT (window) currently
 * has focus, whether a gamepad object is visible at all (Chromium's view), and whether the
 * main-process evdev reader has gamepad device nodes open that have never produced an intent.
 *
 * `docFocused` is checked FIRST and short-circuits every other variant. Measured on a real Valve
 * Steam Machine (2026-07-30, CDP): `document.hasFocus() === false` while the OS held a live
 * controller open and fed it 1.1MB of real input in 45s — Chromium only exposes
 * `navigator.getGamepads()` to a focused document (deliberate, documented behaviour), so an
 * unfocused window sees `connected: false` forever regardless of how many real pads exist. Without
 * this check first, that case would render as "no controller detected -> go fix Steam Input",
 * which sends the operator to fix a Steam setting that was never broken — the actual bug is ours
 * (the window not taking focus; see createWindow() in main/index.ts), not the user's Steam Input
 * config.
 *
 * NOTE (2026-09-04): main/steam/force-input.ts now fires `steam://forceinputappid/<AppID>` at
 * startup/focus specifically to prevent Steam from ever assigning the desktop layout in the
 * first place (the actual, universal fix — see that module's own doc comment for the on-hardware
 * measurement). This hint and its `desktopLayout` diagnosis remain correct and are NOT redundant:
 * they are what still fires if the force-apply call itself fails (no `steam` on PATH, no
 * `SteamAppId` in env because Steam didn't launch us, `-ifrunning` racing Steam's own activation
 * and losing) — i.e. the fallback diagnosis for the fix's own failure mode, not a duplicate of it.
 *
 * `desktopLayout` is the newer, more specific diagnosis for what otherwise looks like `noPad`:
 * measured on a Valve Steam Machine (2026-09-04) that Steam assigns a non-Steam shortcut
 * `AllowDesktopConfig = 1` and never clears it for an Electron app, so the desktop layout stays
 * active forever — every button/trigger becomes a mouse/keyboard event, Chromium never sees a
 * gamepad (`connected: false`), yet the main-process evdev reader's device nodes for the emulated
 * `Microsoft X-Box 360 pad`s ARE open (Steam still creates them) and simply never receive a
 * button/HAT event. `readerDevicesOpen > 0 && readerIntentsEmitted === 0` under Game Mode is that
 * exact signature, and it names the actual fix (turn off "Use Desktop Configuration in Launcher")
 * instead of the generic, previously-ineffective "choose a Gamepad template" advice. It takes
 * precedence over `noPad` (i.e. only replaces what would otherwise be the least-specific message)
 * — a `connected: true` pad still gets the existing `silentPad` diagnosis, which is already a more
 * specific claim (a live pad IS visible, Steam is just routing input elsewhere) than this one.
 *
 * `sawNonGamepadInputSinceLaunch` is a REQUIRED fourth condition, not decoration: without it,
 * `readerDevicesOpen > 0 && readerIntentsEmitted === 0` is also exactly what a perfectly healthy,
 * untouched session looks like — Steam's evdev nodes for the emulated pad open within a second of
 * ANY Game Mode launch (regardless of AllowDesktopConfig), and "zero intents emitted" is true of
 * every session until the very first button press. Past the grace window, an operator who simply
 * hasn't touched their (working) pad yet would otherwise get told to flip a Steam setting that was
 * never wrong — worse than the old `noPad` message it replaces, because it fires for everyone, not
 * just the broken case. The actual desktop-layout signature is not "no input" (a healthy launch has
 * that too) but "input arriving as mouse/keyboard instead of gamepad" — a trackpad drives mouse
 * motion, triggers become clicks, buttons become keys. `sawNonGamepadInputSinceLaunch` names that:
 * it is true only once the renderer has observed a REAL (non-synthetic) keydown/mousemove/
 * mousedown/wheel event since launch (see useInput.ts, which sets `sawNonGamepadInputAtom` off the
 * same listeners that already drive `modalityAtom`). A healthy, untouched session — no input of any
 * kind — correctly falls through to `noPad`, exactly as before this feature existed.
 */
export function selectHintMessageKind(input: {
  docFocused: boolean;
  connected: boolean;
  isGameMode: boolean;
  readerDevicesOpen: number;
  readerIntentsEmitted: number;
  sawNonGamepadInputSinceLaunch: boolean;
}): HintMessageKind {
  if (!input.docFocused) return 'unfocused';
  if (input.connected) return 'silentPad';
  const desktopLayout = input.isGameMode
    && input.readerDevicesOpen > 0
    && input.readerIntentsEmitted === 0
    && input.sawNonGamepadInputSinceLaunch;
  return desktopLayout ? 'desktopLayout' : 'noPad';
}
