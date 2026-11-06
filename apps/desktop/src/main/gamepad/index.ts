// Real (non-injected) wiring of GamepadReader into the running Electron main process. Kept
// separate from reader.ts so reader.ts stays pure/testable with no direct fs/stream dependency.
import { readFileSync } from 'node:fs';
import type { GamepadReaderSnapshot } from '../../shared/types';
import { createSysfsOps } from './discovery';
import { drainDevices, openDeviceNode } from './device';
import { GamepadReader, type GamepadReaderDeps, type IntentListener } from './reader';

// ~60Hz tick for repeat-timing granularity — the cadence GamepadPoller gets for free from
// requestAnimationFrame, reproduced here with setInterval since the main process has no rAF.
const POLL_INTERVAL_MS = 16;

/** What createEvdevGamepadReader hands back: teardown, plus a way to read the reader's
 *  observability counters for the diagnostics snapshot (see writeDiagnosticsSnapshot in
 *  main/index.ts and GamepadReaderSnapshot in shared/types.ts). `getState()` is cheap (no
 *  allocation beyond the returned snapshot object) and safe to call at any time, including on
 *  non-Linux platforms where the underlying GamepadReader never started — it just reports all
 *  zeros/empty there. */
export interface EvdevGamepadReaderHandle {
  stop(): void;
  getState(): GamepadReaderSnapshot;
  /** A Steam Input virtual pad is open, so there is a pad that can work Steam's own UI. */
  steamPadOpen(): boolean;
}

/**
 * Starts an evdev GamepadReader wired to the real filesystem/devices and forwards emitted
 * intents to `onIntent`. No-ops cleanly on non-Linux platforms (GamepadReader.start() handles
 * that). Returns a handle exposing `stop()` (halts polling, hotplug rescanning, and closes any
 * open device handles) and `getState()` (the reader's current observability snapshot).
 *
 * Set LOADKIT_GAMEPAD_DEBUG=1 to log unrecognised evdev button/axis codes — useful for
 * verifying the BUTTON_INTENT/axis mapping in intent-state.ts against a real device.
 */
export function createEvdevGamepadReader(
  onIntent: IntentListener,
  onDevicesChanged?: GamepadReaderDeps['onDevicesChanged'],
): EvdevGamepadReaderHandle {
  const reader = new GamepadReader({
    platform: process.platform,
    sysfs: createSysfsOps(),
    openDevice: openDeviceNode,
    readSteamPads: () => {
      const file = process.env['SteamVirtualGamepadInfo'];
      return file ? readFileSync(file, 'utf8') : null;
    },
    now: () => Date.now(),
    log: (msg) => console.error(msg),
    debug: process.env['LOADKIT_GAMEPAD_DEBUG'] === '1',
    onDevicesChanged,
  });
  const unsubscribe = reader.subscribe(onIntent);
  reader.start();
  const pollTimer = process.platform === 'linux' ? setInterval(() => { drainDevices(); reader.poll(); }, POLL_INTERVAL_MS) : null;
  return {
    stop: () => {
      unsubscribe();
      if (pollTimer) clearInterval(pollTimer);
      reader.stop();
    },
    getState: () => reader.getState(),
    steamPadOpen: () => reader.steamPadOpen(),
  };
}
