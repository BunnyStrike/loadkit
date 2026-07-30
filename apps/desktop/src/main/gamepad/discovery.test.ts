import { describe, it, expect } from 'vitest';
import { discoverGamepads, isGamepadName, type SysfsOps } from './discovery';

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
});
