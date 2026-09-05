// Real (non-injected) wiring of GamepadReader into the running Electron main process. Kept
// separate from reader.ts so reader.ts stays pure/testable with no direct fs/stream dependency.
import { createReadStream } from 'node:fs';
import type { NavIntent, GamepadReaderSnapshot } from '../../shared/types';
import { createSysfsOps } from './discovery';
import { GamepadReader, type DeviceHandle } from './reader';
import { INPUT_EVENT_SIZE } from './struct';

// ~60Hz tick for repeat-timing granularity — the cadence GamepadPoller gets for free from
// requestAnimationFrame, reproduced here with setInterval since the main process has no rAF.
const POLL_INTERVAL_MS = 16;

// A multiple of the 24-byte input_event struct, so the read stream's internal buffer size is
// never itself the reason a read lands on an awkward boundary (InputEventStreamParser buffers
// correctly regardless, but there's no reason to invite avoidable partial-struct chunking).
const READ_CHUNK_SIZE = INPUT_EVENT_SIZE * 1024;

function openRealDevice(devicePath: string): DeviceHandle | null {
  try {
    const stream = createReadStream(devicePath, { highWaterMark: READ_CHUNK_SIZE });
    let errorCb: ((err: Error) => void) | undefined;
    let endCb: (() => void) | undefined;
    let closeCb: (() => void) | undefined;
    stream.on('error', (err) => errorCb?.(err));
    // A device node reaching 'end' or 'close' with no error at all is real — see DeviceHandle's
    // onEnd/onClose doc comments and GamepadReader's handling of both, which treats this exactly
    // like an error: close quietly, drop it, let the next rescan reopen it.
    stream.on('end', () => endCb?.());
    stream.on('close', () => closeCb?.());
    return {
      onData: (cb) => {
        stream.on('data', (chunk) => cb(chunk as Buffer));
      },
      onError: (cb) => {
        errorCb = cb;
      },
      onEnd: (cb) => {
        endCb = cb;
      },
      onClose: (cb) => {
        closeCb = cb;
      },
      close: () => {
        stream.close();
      },
    };
  } catch {
    return null;
  }
}

/** What createEvdevGamepadReader hands back: teardown, plus a way to read the reader's
 *  observability counters for the diagnostics snapshot (see writeDiagnosticsSnapshot in
 *  main/index.ts and GamepadReaderSnapshot in shared/types.ts). `getState()` is cheap (no
 *  allocation beyond the returned snapshot object) and safe to call at any time, including on
 *  non-Linux platforms where the underlying GamepadReader never started — it just reports all
 *  zeros/empty there. */
export interface EvdevGamepadReaderHandle {
  stop(): void;
  getState(): GamepadReaderSnapshot;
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
export function createEvdevGamepadReader(onIntent: (intent: NavIntent) => void): EvdevGamepadReaderHandle {
  const reader = new GamepadReader({
    platform: process.platform,
    sysfs: createSysfsOps(),
    openDevice: openRealDevice,
    now: () => Date.now(),
    log: (msg) => console.error(msg),
    debug: process.env['LOADKIT_GAMEPAD_DEBUG'] === '1',
  });
  const unsubscribe = reader.subscribe(onIntent);
  reader.start();
  const pollTimer = process.platform === 'linux' ? setInterval(() => reader.poll(), POLL_INTERVAL_MS) : null;
  return {
    stop: () => {
      unsubscribe();
      if (pollTimer) clearInterval(pollTimer);
      reader.stop();
    },
    getState: () => reader.getState(),
  };
}
