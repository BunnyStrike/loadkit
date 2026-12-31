import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GamepadReader, type DeviceHandle, type GamepadReaderDeps } from './reader';
import type { SysfsOps } from './discovery';
import { EV_KEY, EV_ABS, BTN_A, ABS_HAT0Y } from './codes';
import { REPEAT_EVERY, STALE_HOLD_MS } from './intent-state';

/** A fake device handle whose onData/onError/onEnd/onClose callbacks the test can invoke
 *  directly — no real stream or filesystem involved. */
function fakeHandle() {
  let dataCb: ((chunk: Buffer) => void) | undefined;
  let errorCb: ((err: Error) => void) | undefined;
  let endCb: (() => void) | undefined;
  let closeCb: (() => void) | undefined;
  const close = vi.fn();
  const handle: DeviceHandle = {
    onData: (cb) => { dataCb = cb; },
    onError: (cb) => { errorCb = cb; },
    onEnd: (cb) => { endCb = cb; },
    onClose: (cb) => { closeCb = cb; },
    close,
  };
  return {
    handle,
    close,
    emitData: (chunk: Buffer) => dataCb?.(chunk),
    emitError: (err: Error) => errorCb?.(err),
    emitEnd: () => endCb?.(),
    emitClose: () => closeCb?.(),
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
      const currentNames: Record<string, string> = {};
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

  // The bug fixed alongside onEnd/onClose below: the error path deleted the device from
  // `this.devices` but never cleared `loggedFailures` for its eventName, unlike rescan()'s vanish
  // branch — so a device that errored and later reappeared under the SAME eventName (a real
  // hotplug re-open, not a rename) stayed permanently silenced instead of getting to log its next
  // failure, same as any other reappearing device.
  it('a device that errors and reappears under the SAME eventName logs its next failure (loggedFailures cleared)', () => {
    const log = vi.fn();
    const firstOpen = fakeHandle();
    let openCount = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      // First open succeeds (errors later); every reopen after that fails outright, so the
      // SECOND logged failure is unambiguously the reappearance-after-error, not a second
      // successful open.
      openDevice: () => { openCount++; return openCount === 1 ? firstOpen.handle : null; },
      log,
    });
    const reader = new GamepadReader(deps);
    reader.rescan(); // opens successfully (openCount 1), no log yet
    firstOpen.emitError(new Error('device disappeared')); // error path: 1st log + must clear loggedFailures
    reader.rescan(); // reappears under the same eventName, open fails (openCount 2)

    // Two distinct occasions logged: the runtime error, then the reappearance's open failure.
    // Without clearing loggedFailures on the error path, this second log would be suppressed by
    // the existing once-per-device dedup and this count would stay at 1.
    const openFailureLogs = log.mock.calls.filter(([msg]) => String(msg).includes('could not open'));
    expect(openFailureLogs).toHaveLength(2);
  });
});

describe('GamepadReader — stream end/close', () => {
  // The measured bug: openRealDevice only ever wired 'data'/'error', so a device stream that
  // ended or closed with NO error at all left the device listed in `this.devices` and mute
  // forever — the next rescan saw it "still open" and never reopened it.
  it('an unsolicited stream "end" closes the device, drops it, and counts a streamEnd', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => pad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    expect(reader.getState().devices).toHaveLength(1);

    expect(() => pad.emitEnd()).not.toThrow();

    expect(pad.close).toHaveBeenCalledTimes(1);
    expect(reader.getState().devices).toHaveLength(0);
    expect(reader.getState().streamEnds).toBe(1);
  });

  it('an unsolicited stream "close" (no prior end/error) is handled the same way', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => pad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    expect(() => pad.emitClose()).not.toThrow();

    expect(pad.close).toHaveBeenCalledTimes(1);
    expect(reader.getState().devices).toHaveLength(0);
    expect(reader.getState().streamEnds).toBe(1);
  });

  it('a device that ends its stream reappears cleanly on the next rescan', () => {
    const oldPad = fakeHandle();
    const newPad = fakeHandle();
    let opened = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => (opened++ === 0 ? oldPad.handle : newPad.handle),
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    oldPad.emitEnd();
    expect(reader.getState().devices).toHaveLength(0);

    reader.rescan(); // same eventName, still listed by sysfs -> reopens
    expect(reader.getState().devices).toEqual([{ path: '/dev/input/event256', name: 'Microsoft X-Box 360 pad 1' }]);

    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));
    newPad.emitData(btnPress(BTN_A));
    reader.poll();
    expect(received).toEqual(['confirm']);
  });

  // The guard that matters: GamepadReader's OWN teardown (rescan's vanish branch, stop()) also
  // calls handle.close() — which, on the REAL stream, fires 'close' too. That must NOT be
  // double-counted as a streamEnd or re-trigger cleanup for an entry already gone.
  it("does not count a streamEnd for the reader's OWN close() during a vanish (no double-counting)", () => {
    const oldPad = fakeHandle();
    let currentNames: Record<string, string> = { event256: 'Microsoft X-Box 360 pad 1' };
    const deps = baseDeps({
      sysfs: { listEventDirs: () => Object.keys(currentNames), readDeviceName: (d) => currentNames[d] ?? null },
      openDevice: () => oldPad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    currentNames = {}; // device vanishes from sysfs
    reader.rescan(); // closeQuietly() calls oldPad.close(), deletes it from this.devices
    expect(oldPad.close).toHaveBeenCalledTimes(1);
    expect(reader.getState().streamEnds).toBe(0);

    // The real stream's 'close' event still fires asynchronously after our own close() call —
    // simulate that arriving late, after this entry is already gone from `this.devices`.
    expect(() => oldPad.emitClose()).not.toThrow();
    expect(reader.getState().streamEnds).toBe(0); // not double-counted
    expect(reader.getState().devices).toHaveLength(0);
  });

  it('does not count a streamEnd for the reader\'s own close() during stop()', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event256: 'Microsoft X-Box 360 pad 1' }),
      openDevice: () => pad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    reader.stop();
    expect(pad.close).toHaveBeenCalledTimes(1);

    expect(() => pad.emitClose()).not.toThrow();
    expect(reader.getState().streamEnds).toBe(0);
  });
});

describe('GamepadReader — observability (getState)', () => {
  it('starts with all counters zero/empty and no devices', () => {
    const reader = new GamepadReader(baseDeps());
    expect(reader.getState()).toEqual({
      devices: [],
      eventsRead: 0,
      intentsEmitted: 0,
      lastIntent: null,
      lastEventAt: null,
      errors: 0,
      lastError: null,
      rescans: 0,
      lastRescanAt: null,
      staleHoldReleases: 0,
      streamEnds: 0,
    });
  });

  it('lists currently-open devices by path and name', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    expect(reader.getState().devices).toEqual([{ path: '/dev/input/event14', name: 'Microsoft X-Box 360 pad 0' }]);
  });

  // THE DISCRIMINATING PAIR. eventsRead and intentsEmitted must be free to disagree — that
  // disagreement is the entire diagnostic value of tracking both (see GamepadReaderSnapshot's
  // doc comment in shared/types.ts: it's what separates "Steam is grabbing the device" from "our
  // own intent-derivation is swallowing real input"). This test uses an evdev code with no
  // BUTTON_INTENT mapping (see intent-state.ts) — DeviceIntentState.applyKey silently drops it,
  // so the raw event is unambiguously READ but can never become a NavIntent.
  it('eventsRead counts every raw evdev event read, independent of whether it produces an intent', () => {
    const pad = fakeHandle();
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => 42,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    pad.emitData(encodeEvent(EV_KEY, 0x999, 1)); // unmapped code: read, but never becomes an intent
    pad.emitData(encodeEvent(EV_KEY, 0x999, 0));
    reader.poll();

    const state = reader.getState();
    expect(state.eventsRead).toBe(2);
    expect(state.intentsEmitted).toBe(0);
    expect(state.lastEventAt).toBe(42);
    expect(state.lastIntent).toBeNull();
  });

  it('intentsEmitted counts only actually-emitted intents, and lastIntent carries the injected now()', () => {
    const pad = fakeHandle();
    let t = 100;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => t,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    pad.emitData(btnPress(BTN_A));
    t = 200;
    reader.poll();

    const state = reader.getState();
    expect(state.eventsRead).toBe(1);
    expect(state.intentsEmitted).toBe(1);
    expect(state.lastIntent).toEqual({ intent: 'confirm', at: 200 });
  });

  it('counts a sysfs enumeration failure as an error and retains its message', () => {
    const sysfs: SysfsOps = {
      listEventDirs: () => { throw new Error('boom'); },
      readDeviceName: () => null,
    };
    const reader = new GamepadReader(baseDeps({ sysfs }));
    reader.rescan();

    const state = reader.getState();
    expect(state.errors).toBe(1);
    expect(state.lastError?.message).toMatch(/sysfs enumeration failed/);
  });

  it('counts an unopenable device as an error and retains its message', () => {
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => null,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    const state = reader.getState();
    expect(state.errors).toBe(1);
    expect(state.lastError?.message).toMatch(/could not open/);
  });

  it('rescans counts every re-enumeration and records when the last one ran', () => {
    let t = 1000;
    const reader = new GamepadReader(baseDeps({ now: () => t }));

    reader.rescan();
    expect(reader.getState().rescans).toBe(1);
    expect(reader.getState().lastRescanAt).toBe(1000);

    t = 2000;
    reader.rescan();
    expect(reader.getState().rescans).toBe(2);
    expect(reader.getState().lastRescanAt).toBe(2000);
  });
});

describe('GamepadReader — stale-hold release', () => {
  // The measured bug (diagnostics on hardware): eventsRead frozen, zero errors, intentsEmitted
  // climbing ~7.6/s forever — a d-pad 'down' press whose release never arrives because the
  // device went completely silent (consistent with Steam EVIOCGRAB'ing it, though that root
  // cause is unconfirmed and NOT what this fix addresses — see releaseIfStale's doc comment).
  it('a press with no release stops repeating once the device is silent for STALE_HOLD_MS — bounded, not forever', () => {
    const pad = fakeHandle();
    let t = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => t,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));

    pad.emitData(encodeEvent(EV_ABS, ABS_HAT0Y, 1)); // d-pad down — pressed, never released
    reader.poll();

    // Poll at the real cadence well past STALE_HOLD_MS with NO further device data.
    for (let i = 0; i < 50; i++) {
      t += REPEAT_EVERY;
      reader.poll();
    } // t reaches 6000, past the 5000ms threshold
    const countAfterStale = received.length;
    expect(countAfterStale).toBeGreaterThan(1); // it DID repeat for a while first — not a regression to zero repeats

    // Keep polling far longer, still with no device data. If the latch were still active this
    // would keep climbing (the measured bug: 1072 extra intents over 141s with eventsRead frozen).
    for (let i = 0; i < 100; i++) {
      t += REPEAT_EVERY;
      reader.poll();
    } // t reaches 18000
    expect(received.length).toBe(countAfterStale); // bounded — stopped, not still repeating
    expect(reader.getState().staleHoldReleases).toBe(1);
  });

  // THE TRAP. evdev is edge-triggered: a genuinely held direction produces NO further events
  // either, so this guard must not fire before STALE_HOLD_MS or it breaks real held-direction
  // navigation. This test is what stops a future reader from "fixing" the timeout to something
  // short — see the comment on STALE_HOLD_MS in intent-state.ts.
  it('THE TRAP — a legitimate hold under STALE_HOLD_MS keeps repeating normally, unreleased', () => {
    const pad = fakeHandle();
    let t = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => t,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();
    const received: string[] = [];
    reader.subscribe((intent) => received.push(intent));

    pad.emitData(encodeEvent(EV_ABS, ABS_HAT0Y, 1));
    reader.poll();

    // Poll up to just under STALE_HOLD_MS with no new device data — same silence as a real hold.
    for (let i = 0; i < 40; i++) {
      t += REPEAT_EVERY;
      reader.poll();
    } // t reaches 4800, < 5000

    expect(reader.getState().staleHoldReleases).toBe(0);
    expect(received.length).toBeGreaterThan(1); // still actively repeating — never released
  });

  it('a new event from the device resets its staleness clock — the hold survives', () => {
    const pad = fakeHandle();
    let t = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => t,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    pad.emitData(encodeEvent(EV_ABS, ABS_HAT0Y, 1));
    reader.poll();

    // Almost at the threshold from the original press, then a fresh event arrives.
    t = 4900;
    reader.poll();
    pad.emitData(encodeEvent(EV_ABS, ABS_HAT0Y, 1)); // resets this device's lastEventAt to 4900
    t = 4900 + 100;
    reader.poll();
    expect(reader.getState().staleHoldReleases).toBe(0);

    // STALE_HOLD_MS after the ORIGINAL press (t=5000+) would have released it if the clock hadn't
    // reset — confirm it's still held here.
    t = STALE_HOLD_MS + 100;
    reader.poll();
    expect(reader.getState().staleHoldReleases).toBe(0);

    // Only STALE_HOLD_MS after the FRESH event (4900) should it actually release.
    t = 4900 + STALE_HOLD_MS + 100;
    reader.poll();
    expect(reader.getState().staleHoldReleases).toBe(1);
  });

  it('staleHoldReleases increments exactly once per release, not once per poll tick, and logs once', () => {
    const pad = fakeHandle();
    const log = vi.fn();
    let t = 0;
    const deps = baseDeps({
      sysfs: fakeSysfs({ event14: 'Microsoft X-Box 360 pad 0' }),
      openDevice: () => pad.handle,
      now: () => t,
      log,
    });
    const reader = new GamepadReader(deps);
    reader.rescan();

    pad.emitData(encodeEvent(EV_ABS, ABS_HAT0Y, 1));
    reader.poll();

    // Cross the threshold, then keep polling MANY more times with the device still silent — a
    // 120ms tight loop must not re-log/re-count this on every subsequent tick.
    for (let i = 0; i < 200; i++) {
      t += REPEAT_EVERY;
      reader.poll();
    } // t reaches 24000, ~4.8x past the threshold

    expect(reader.getState().staleHoldReleases).toBe(1);
    const staleLogCalls = log.mock.calls.filter(([msg]) => String(msg).includes('silent for'));
    expect(staleLogCalls).toHaveLength(1);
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

describe('GamepadReader — device change reports', () => {
  it('reports the open devices after the first rescan and again only when the set changes', () => {
    let names: Record<string, string> = { event3: 'Microsoft X-Box 360 pad 0' };
    const onDevicesChanged = vi.fn();
    const reader = new GamepadReader(baseDeps({
      sysfs: {
        listEventDirs: () => Object.keys(names),
        readDeviceName: (d) => names[d] ?? null,
        readDeviceId: (_d, which) => (which === 'vendor' ? '045e' : '028e'),
      },
      openDevice: () => fakeHandle().handle,
      onDevicesChanged,
    }));
    reader.rescan();
    reader.rescan();
    expect(onDevicesChanged).toHaveBeenCalledTimes(1);
    expect(onDevicesChanged).toHaveBeenLastCalledWith([
      { path: '/dev/input/event3', name: 'Microsoft X-Box 360 pad 0', vendor: '045e', product: '028e' },
    ]);
    names = {};
    reader.rescan();
    expect(onDevicesChanged).toHaveBeenCalledTimes(2);
    expect(onDevicesChanged).toHaveBeenLastCalledWith([]);
  });

  it('reports a pad that was unplugged and plugged back under the same path between two rescans (LOAD-153)', () => {
    const names: Record<string, string> = { event14: 'Microsoft X-Box 360 pad 0' };
    const handles: ReturnType<typeof fakeHandle>[] = [];
    const onDevicesChanged = vi.fn();
    const reader = new GamepadReader(baseDeps({
      sysfs: {
        listEventDirs: () => Object.keys(names),
        readDeviceName: (d) => names[d] ?? null,
        readDeviceId: (_d, which) => (which === 'vendor' ? '045e' : '028e'),
      },
      openDevice: () => { const h = fakeHandle(); handles.push(h); return h.handle; },
      onDevicesChanged,
    }));
    reader.rescan();
    expect(onDevicesChanged).toHaveBeenCalledTimes(1);
    // Unplugged: the read fails (ENODEV) and the reader drops the node. Plugged back before the next rescan.
    handles[0]!.emitError(new Error('ENODEV'));
    reader.rescan();
    expect(handles).toHaveLength(2);
    expect(onDevicesChanged).toHaveBeenCalledTimes(2);
    expect(onDevicesChanged).toHaveBeenLastCalledWith([
      { path: '/dev/input/event14', name: 'Microsoft X-Box 360 pad 0', vendor: '045e', product: '028e' },
    ]);
    // Nothing touched since: no report.
    reader.rescan();
    expect(onDevicesChanged).toHaveBeenCalledTimes(2);
  });

  it('survives an observer that throws', () => {
    const reader = new GamepadReader(baseDeps({ onDevicesChanged: () => { throw new Error('boom'); } }));
    expect(() => reader.rescan()).not.toThrow();
  });
});

describe('GamepadReader — intent sources', () => {
  function twoPads() {
    const raw = fakeHandle();
    const virtual = fakeHandle();
    const handles: Record<string, ReturnType<typeof fakeHandle>> = {
      '/dev/input/event12': raw,
      '/dev/input/event7': virtual,
    };
    const reader = new GamepadReader(baseDeps({
      sysfs: fakeSysfs({ event12: 'Microsoft X-Box 360 pad 1', event7: 'Microsoft X-Box 360 pad 0' }),
      openDevice: (path) => handles[path]?.handle ?? null,
    }));
    reader.rescan();
    const seen: Array<{ intent: string; sources: readonly string[] }> = [];
    reader.subscribe((intent, sources) => seen.push({ intent, sources }));
    return { raw, virtual, reader, seen };
  }

  it('one button held on two devices in the same tick is one intent listing both paths, sorted', () => {
    const { raw, virtual, reader, seen } = twoPads();
    raw.emitData(btnPress(BTN_A));
    virtual.emitData(btnPress(BTN_A));
    reader.poll();
    expect(seen).toEqual([{ intent: 'confirm', sources: ['/dev/input/event12', '/dev/input/event7'] }]);
  });

  it('one button held on a single device lists just that path', () => {
    const { virtual, reader, seen } = twoPads();
    virtual.emitData(btnPress(BTN_A));
    reader.poll();
    expect(seen).toEqual([{ intent: 'confirm', sources: ['/dev/input/event7'] }]);
  });
});

describe('GamepadReader and the pads Steam wraps', () => {
  const sysfs: SysfsOps = {
    listEventDirs: () => ['event8', 'event14'],
    readDeviceName: (d) => (d === 'event8' ? 'Sony Interactive Entertainment DualSense Wireless Controller' : 'Microsoft X-Box 360 pad 0'),
    readDeviceId: (d, which) => (d === 'event8' ? { vendor: '054c', product: '0ce6' } : { vendor: '28de', product: '11ff' })[which],
  };
  const slots = '[slot 0]\nname=PS5 Controller\nVID=0x054c\nPID=0x0ce6\n';

  it('opens only Steam\'s node once Steam lists the pad, and closes a raw node it already opened', () => {
    const handles = new Map<string, ReturnType<typeof fakeHandle>>();
    let file = '';
    const reader = new GamepadReader({
      platform: 'linux',
      sysfs,
      openDevice: (path) => { const h = fakeHandle(); handles.set(path, h); return h.handle; },
      readSteamPads: () => file,
      now: () => 0,
      log: () => {},
    });
    reader.rescan();
    expect([...handles.keys()].sort()).toEqual(['/dev/input/event14', '/dev/input/event8']);
    file = slots;
    reader.rescan();
    expect(handles.get('/dev/input/event8')!.close).toHaveBeenCalled();
    expect(handles.get('/dev/input/event14')!.close).not.toHaveBeenCalled();
    expect(reader.getState().devices.map((d) => d.path)).toEqual(['/dev/input/event14']);
  });

  it('says whether a Steam pad is open', () => {
    const reader = new GamepadReader({ platform: 'linux', sysfs, openDevice: () => fakeHandle().handle, now: () => 0, log: () => {} });
    expect(reader.steamPadOpen()).toBe(false);
    reader.rescan();
    expect(reader.steamPadOpen()).toBe(true);
  });

  it('keeps both nodes when the slot file cannot be read', () => {
    const reader = new GamepadReader({
      platform: 'linux',
      sysfs,
      openDevice: () => fakeHandle().handle,
      readSteamPads: () => { throw new Error('EACCES'); },
      now: () => 0,
      log: () => {},
    });
    reader.rescan();
    expect(reader.getState().devices).toHaveLength(2);
  });
});
