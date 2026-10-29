// The on-device test channel's wire format. Loadkit writes one JSON line per event to a Unix socket;
// the Mac-side controller suite (reached through a device helper) reads them to see what Loadkit did
// with each press. Report-only: nothing here changes Loadkit's behaviour. Timestamps (`at`) are
// CLOCK_MONOTONIC milliseconds, so a runner and Loadkit on one machine can order events without
// wall-clock skew.
import type { NavIntent } from './types';

/** File name in userData: the channel exists only while this file does. */
export const TEST_CHANNEL_FLAG = 'test-channel';

export function testChannelSocketPath(runtimeDir: string): string {
  return `${runtimeDir}/loadkit-test-channel.sock`;
}

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type TestChannelEvent =
  | { t: 'hello'; at: number; pid: number; version: string }
  // `label` names the focused element for a person: its aria-label, else title, else text (80 chars at most), so a suite can find "the tile called X" when the Norigin key says nothing.
  | { t: 'nav'; at: number; route: string | null; focus: string | null; ring: boolean; label?: string }
  | { t: 'press'; at: number; path: 'evdev' | 'chromium'; intent: NavIntent; fate: 'acted' | 'held' | 'folded'; node?: string }
  | { t: 'gate'; at: number; suspended: boolean; via: 'gamescope' | 'focus' | 'failed' }
  | { t: 'steamInput'; at: number; action: 'pin' | 'release'; appId: string; ok: boolean }
  | { t: 'devices'; at: number; devices: { path: string; name: string; vendor: string | null; product: string | null }[] }
  | { t: 'frame'; at: number; rendererAt: number };

/** `at` is stamped by the channel unless the caller already has a better timestamp. */
export type TestChannelEmit = (e: DistributiveOmit<TestChannelEvent, 'at'> & { at?: number }) => void;

/** What the renderer reports; main stamps `at` on receipt. `frame.rendererAt` is the renderer's own `performance.now()`. */
export type RendererTestChannelEvent = DistributiveOmit<Extract<TestChannelEvent, { t: 'nav' | 'press' | 'frame' }>, 'at'>;
