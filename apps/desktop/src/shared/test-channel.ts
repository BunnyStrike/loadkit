// The on-device test channel's wire format. Loadkit writes one JSON line per event to a Unix socket;
// the Mac-side controller suite (reached through a device helper) reads them to see what Loadkit did
// with each press. Report-only: nothing here changes Loadkit's behaviour. Timestamps (`at`) are
// CLOCK_MONOTONIC milliseconds, so a runner and Loadkit on one machine can order events without
// wall-clock skew.
import type { NavIntent } from './types';

/** File name in userData: the channel exists only while this file does. */
export const TEST_CHANNEL_FLAG = 'test-channel';

/**
 * File name in userData: while this file AND `test-channel` both exist, every launch path in main refuses (a game, a
 * mod, an app, a benchmark run) and says so with a `launchBlocked` event. The suite sets it around the checks that
 * press buttons on Loadkit's home, where one mapped-wrong press can start the last game. Read at launch time.
 */
export const TEST_CHANNEL_NO_LAUNCH_FLAG = 'test-channel-no-launch';

/** What this build of the channel can do, sent in `hello` so a runner can refuse to rely on a feature an older build lacks. */
export const TEST_CHANNEL_FEATURES: readonly string[] = ['launchLock'];

/**
 * The directory the socket lives in: `XDG_RUNTIME_DIR`, else `/run/user/<uid>`. The device helper (device-suite/device/channel.py
 * `socket_path`) makes the same choice, so the two always agree where to meet.
 */
export function testChannelRuntimeDir(env: Record<string, string | undefined>, uid: number): string {
  return env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
}

export function testChannelSocketPath(runtimeDir: string): string {
  return `${runtimeDir}/loadkit-test-channel.sock`;
}

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type TestChannelEvent =
  // `features` is absent from builds older than the launch lock: read a missing one as none.
  | { t: 'hello'; at: number; pid: number; version: string; features?: string[] }
  // `label` names the focused element for a person: its aria-label, else title, else text (80 chars at most), so a suite can find "the tile called X" when the Norigin key says nothing.
  | { t: 'nav'; at: number; route: string | null; focus: string | null; ring: boolean; label?: string }
  // `dropped`: an evdev press that reached no renderer, with `why` (LOAD-155); absent from older builds.
  | { t: 'press'; at: number; path: 'evdev' | 'chromium'; intent: NavIntent; fate: 'acted' | 'held' | 'folded' | 'dropped'; node?: string; why?: 'noWindow' | 'rendererNotReady' }
  // `why` (GateReason in main/gamepad/game-gate.ts) is absent from builds older than LOAD-159.
  | { t: 'gate'; at: number; suspended: boolean; via: 'gamescope' | 'focus' | 'failed'; why?: 'steamUi' | 'loadkit' | 'gameRunning' | 'loadkitChild' | 'other' | 'focus' | 'failed' }
  | { t: 'steamInput'; at: number; action: 'pin' | 'release'; appId: string; ok: boolean }
  | { t: 'devices'; at: number; devices: { path: string; name: string; vendor: string | null; product: string | null }[] }
  | { t: 'frame'; at: number; rendererAt: number }
  // A launch was refused because the no-launch flag file exists. `what` is the game id (`store:appId`) or the kind (`mod:<id>`, `app:<id>`, `benchmark:<slug>`, ...).
  | { t: 'launchBlocked'; at: number; what: string };

/** `at` is stamped by the channel unless the caller already has a better timestamp. */
export type TestChannelEmit = (e: DistributiveOmit<TestChannelEvent, 'at'> & { at?: number }) => void;

/** What the renderer reports; main stamps `at` on receipt. `frame.rendererAt` is the renderer's own `performance.now()`. */
export type RendererTestChannelEvent = DistributiveOmit<Extract<TestChannelEvent, { t: 'nav' | 'press' | 'frame' }>, 'at'>;
