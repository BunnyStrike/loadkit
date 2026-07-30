import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GamepadReader, type DeviceHandle, type GamepadReaderDeps } from './reader';
import type { SysfsOps } from './discovery';
import { EV_KEY, BTN_A } from './codes';

/** A fake device handle whose onData/onError callbacks the test can invoke directly — no real
 *  stream or filesystem involved. */
function fakeHandle() {
  let dataCb: ((chunk: Buffer) => void) | undefined;
  let errorCb: ((err: Error) => void) | undefined;
  const close = vi.fn();
  const handle: DeviceHandle = {
    onData: (cb) => { dataCb = cb; },
    onError: (cb) => { errorCb = cb; },
    close,
  };
  return {
    handle,
    close,
    emitData: (chunk: Buffer) => dataCb?.(chunk),
    emitError: (err: Error) => errorCb?.(err),
  };
}

function encodeEvent(type: number, code: number, value: number): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt16LE(type, 16);
  buf.writeUInt16LE(code, 18);
  buf.writeInt32LE(value, 20);
  return buf;
}

function btnPress(code: number): Buffer {
  return encodeEvent(EV_KEY, code, 1);
}

function fakeSysfs(entries: Record<string, string>): SysfsOps {
  return {
    listEventDirs: () => Object.keys(entries),
    readDeviceName: (d) => entries[d] ?? null,
  };
}

function baseDeps(overrides: Partial<GamepadReaderDeps> = {}): GamepadReaderDeps {
  return {
    platform: 'linux',
    sysfs: fakeSysfs({}),
    openDevice: () => null,
    now: () => 0,
    log: vi.fn(),
    ...overrides,
  };
}

describe('GamepadReader — multi-device', () => {
  it('emits intents from a SECOND device when the first is idle (the exact Steam Input bug)', () => {
    const pad1 = fakeHandle(); // idle — never sends data, exactly like the held pad Chromium bound
    const pad2 = fakeHandle(); // this is the one carrying real input
    const handles: Record<string, ReturnType<typeof fakeHandle>> = {
      '/dev/input/event256': pad1,
      '/dev/input/event257': pad2,
    };
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1', event257: 'Microsoft X-Box 360 pad 2' }),
      openDevice: (path) => handles[path]?.handle ?? null,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));

    // pad1 stays silent; pad2 gets a real button press.
    pad2.emitData(btnPress(BTN_A));
    reader.poll();

    expect(received).toEqual(['confirm']);
  });

  it('unions intents from multiple simultaneously-active devices', () => {
    const padA = fakeHandle();
    const padB = fakeHandle();
    const handles: Record<string, ReturnType<typeof fakeHandle>> = {
      '/dev/input/event10': padA,
      '/dev/input/event11': padB,
    };
    const deps = baseDeps({
      sysfs: fakeSysfs({ event10: 'Microsoft X-Box 360 pad 0', event11: 'Microsoft X-Box 360 pad 1' }),
      openDevice: (path) => handles[path]?.handle ?? null,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));

    padA.emitData(btnPress(BTN_A)); // confirm
    padB.emitData(encodeEvent(EV_KEY, 0x131, 1)); // BTN_B -> back
    reader.poll();

    expect(received.sort()).toEqual(['back', 'confirm']);
  });
});

describe('GamepadReader — hotplug', () => {
  it('closes a vanished device and opens a newly-appeared one on rescan', () => {
    const oldPad = fakeHandle();
    const newPad = fakeHandle();
    let currentNames: Record<string, string> = { event256: 'Microsoft X-Box 360 pad 1' };
    const handles: Record<string, ReturnType<typeof fakeHandle>> = {
      '/dev/input/event256': oldPad,
      '/dev/input/event27': newPad,
    };
    const deps = baseDeps({
      sysfs: { listEventDirs: () => Object.keys(currentNames), readDeviceName: (d) => currentNames[d] ?? null },
      openDevice: (path) => handles[path]?.handle ?? null,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    expect(oldPad.close).not.toHaveBeenCalled();

    // Steam tears down pad 1 and recreates a different emulated pad after a suspend/resume.
    currentNames = { event27: 'Microsoft X-Box 360 pad 0' };
    reader.rescan();

    expect(oldPad.close).toHaveBeenCalledTimes(1);

    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));
    newPad.emitData(btnPress(BTN_A));
    reader.poll();
    expect(received).toEqual(['confirm']);
  });

  it('re-enumerates periodically on its own once started', () => {
    vi.useFakeTimers();
    try {
      let currentNames: Record<string, string> = {};
      const deps = baseDeps({
        sysfs: { listEventDirs: () => Object.keys(currentNames), readDeviceName: (d) => currentNames[d] ?? null },
        openDevice: () => null,
        rescanIntervalMs: 3000,
      });
      const reader = new GamepadReader(deps);
      const rescanSpy = vi.spyOn(reader, 'rescan');
      reader.start();
      expect(rescanSpy).toHaveBeenCalledTimes(1); // initial sweep in start()

      vi.advanceTimersByTime(3000);
      expect(rescanSpy).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(3000);
      expect(rescanSpy).toHaveBeenCalledTimes(3);

      reader.stop();
      vi.advanceTimersByTime(10000);
      expect(rescanSpy).toHaveBeenCalledTimes(3); // stopped — no further rescans
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GamepadReader — device open failures', () => {
  it('logs an unopenable device once, not on every rescan, and does not throw', () => {
    const log = vi.fn();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => null, // simulates a permissions failure
      log,
    });
    const reader = new GamepadReader(deps);
    expect(() => reader.rescan()).not.toThrow();
    expect(() => reader.rescan()).not.toThrow();
    expect(() => reader.rescan()).not.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/could not open/);
  });

  it('does not throw when openDevice itself throws', () => {
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => { throw new Error('EACCES'); },
    });
    const reader = new GamepadReader(deps);
    expect(() => reader.rescan()).not.toThrow();
  });

  it('closes and forgets a device that errors after being opened, without throwing', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => pad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    expect(() => pad.emitError(new Error('device disappeared'))).not.toThrow();
    expect(pad.close).toHaveBeenCalledTimes(1);
  });
});

describe('GamepadReader — non-Linux platforms', () => {
  for (const platform of ['darwin', 'win32'] as const) {
    it(`no-ops cleanly on ${platform}: never touches sysfs, never opens a device, never throws`, () => {
      const listEventDirs = vi.fn(() => ['event256']);
      const readDeviceName = vi.fn(() => 'Microsoft X-Box 360 pad 1');
      const openDevice = vi.fn(() => null);
      const log = vi.fn();
      const deps = baseDeps({ platform, sysfs: { listEventDirs, readDeviceName }, openDevice, log });
      const reader = new GamepadReader(deps);

      expect(() => reader.start()).not.toThrow();
      expect(() => reader.poll()).not.toThrow();
      expect(() => reader.stop()).not.toThrow();

      expect(listEventDirs).not.toHaveBeenCalled();
      expect(openDevice).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });
  }
});
