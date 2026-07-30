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

/** Which of the three on-screen diagnostic messages applies. */
export type HintMessageKind = 'unfocused' | 'noPad' | 'silentPad';

/**
 * Picks the message variant from the two orthogonal facts that matter: whether the DOCUMENT
 * (window) currently has focus, and whether a gamepad object is visible at all.
 *
 * `docFocused` is checked FIRST and short-circuits the other two variants. Measured on a real
 * Valve Steam Machine (2026-07-30, CDP): `document.hasFocus() === false` while the OS held a live
 * controller open and fed it 1.1MB of real input in 45s — Chromium only exposes
 * `navigator.getGamepads()` to a focused document (deliberate, documented behaviour), so an
 * unfocused window sees `connected: false` forever regardless of how many real pads exist. Without
 * this check first, that case would render as "no controller detected -> go fix Steam Input",
 * which sends the operator to fix a Steam setting that was never broken — the actual bug is ours
 * (the window not taking focus; see createWindow() in main/index.ts), not the user's Steam Input
 * config. Once focused, the existing connected/silent distinction still applies unchanged.
 */
export function selectHintMessageKind(input: { docFocused: boolean; connected: boolean }): HintMessageKind {
  if (!input.docFocused) return 'unfocused';
  return input.connected ? 'silentPad' : 'noPad';
}
