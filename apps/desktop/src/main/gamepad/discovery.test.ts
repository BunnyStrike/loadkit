import { describe, it, expect } from 'vitest';
import { discoverGamepads, isGamepadName, createSysfsOps, type SysfsOps } from './discovery';

/** A fake sysfs listing, e.g. mirroring what's actually on the Steam Machine that produced the
 *  measurements this module exists to route around: several emulated Xbox 360 pads alongside the
 *  usual keyboard/mouse/touchpad noise every Linux box has. */
function fakeSysfs(entries: Record<string, string>): SysfsOps {
  return {
    listEventDirs: () => Object.keys(entries),
    readDeviceName: (eventDir) => entries[eventDir] ?? null,
  };
}

describe('discoverGamepads', () => {
  it('selects all "Microsoft X-Box 360 pad N" devices and ignores keyboards/mice', () => {
    const sysfs = fakeSysfs({
      event0: 'AT Translated Set 2 keyboard',
      event1: 'Logitech USB Optical Mouse',
      event2: 'Power Button',
      event27: 'Microsoft X-Box 360 pad 0',
      event256: 'Microsoft X-Box 360 pad 1',
      event257: 'Microsoft X-Box 360 pad 2',
      event300: 'Video Bus',
    });

    const found = discoverGamepads(sysfs);

    expect(found.map((d) => d.eventName).sort()).toEqual(['event256', 'event257', 'event27']);
    expect(found.every((d) => d.name.startsWith('Microsoft X-Box 360 pad'))).toBe(true);
    expect(found.find((d) => d.eventName === 'event256')?.devicePath).toBe('/dev/input/event256');
  });

  it('returns an empty list when nothing looks like a gamepad', () => {
    const sysfs = fakeSysfs({ event0: 'AT Translated Set 2 keyboard', event1: 'Logitech USB Optical Mouse' });
    expect(discoverGamepads(sysfs)).toEqual([]);
  });

  it('skips a device whose name became unreadable mid-enumeration (a real hotplug race)', () => {
    const sysfs = fakeSysfs({ event27: 'Microsoft X-Box 360 pad 0' });
    // Simulate readDeviceName racing a removal: override to return null for this one call.
    const raced: SysfsOps = { listEventDirs: () => ['event27', 'event99'], readDeviceName: (d) => (d === 'event99' ? null : sysfs.readDeviceName(d)) };
    expect(discoverGamepads(raced).map((d) => d.eventName)).toEqual(['event27']);
  });

  it('also recognises other common controller name patterns, not just Xbox', () => {
    expect(isGamepadName('Sony Interactive Entertainment DualSense Wireless Controller')).toBe(true);
    expect(isGamepadName('Nintendo Co., Ltd. Pro Controller')).toBe(true);
    expect(isGamepadName('8BitDo SN30 Pro')).toBe(true);
    expect(isGamepadName('SynPS/2 Synaptics TouchPad')).toBe(false);
  });

  // Measured on a Valve Steam Machine (2026-09-0x): these Puck endpoints are the physical Steam
  // Controller's raw HID/dongle nodes, owned exclusively by Steam Input — opening them is pure
  // waste (blocked reads). A real "Microsoft X-Box 360 pad N" (the emulated device Loadkit must
  // actually read) must keep matching regardless.
  it('excludes "Valve Software Steam Controller Puck" (the raw HID endpoint Steam Input owns)', () => {
    expect(isGamepadName('Valve Software Steam Controller Puck')).toBe(false);
  });
  it('still matches "Microsoft X-Box 360 pad 1" (Steam Input\'s emulated pad Loadkit must read)', () => {
    expect(isGamepadName('Microsoft X-Box 360 pad 1')).toBe(true);
  });
});

describe('vendor and product ids', () => {
  it('reads vendor and product ids, null when missing', () => {
    const sysfs: SysfsOps = {
      listEventDirs: () => ['event3', 'event4'],
      readDeviceName: () => 'Microsoft X-Box 360 pad 0',
      readDeviceId: (eventDir, which) => (eventDir === 'event3' ? (which === 'vendor' ? '045e' : '028e') : null),
    };
    const found = discoverGamepads(sysfs);
    expect(found.find((d) => d.eventName === 'event3')).toMatchObject({ vendor: '045e', product: '028e' });
    expect(found.find((d) => d.eventName === 'event4')).toMatchObject({ vendor: null, product: null });
  });

  it('is null for every device when the ops cannot read ids at all', () => {
    const found = discoverGamepads({ listEventDirs: () => ['event3'], readDeviceName: () => 'Xbox Wireless Controller' });
    expect(found[0]).toMatchObject({ vendor: null, product: null });
  });

  it('the real ops never throw on a device that does not exist', () => {
    expect(createSysfsOps().readDeviceId?.('event-nope', 'vendor')).toBeNull();
  });
});
