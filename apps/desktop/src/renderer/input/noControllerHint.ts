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
