// Device discovery: which /dev/input/eventN nodes are gamepads, found by reading
// /sys/class/input/eventN/device/name (a plain text file the kernel exposes for every input
// device, no permissions issue reading it even when the eventN node itself needs group/ACL
// access).
//
// Measured on the target hardware (a Valve Steam Machine, Steam Game Mode, 2026-07-30): Steam
// Input creates several emulated pads at once, named "Microsoft X-Box 360 pad 0", "...pad 1",
// "...pad 2", etc., and real input can land on ANY of them (event256 one run, event27 another,
// hours apart) — so this must match a set of name patterns and read every match, never assume a
// single name or a single device.
import { readFileSync, readdirSync } from 'node:fs';

/** Exported and extensible on purpose: matched against the full device name string. Add a
 *  pattern here (don't hardcode a single name check) when a new emulated/real pad shows up that
 *  isn't already covered. */
export const GAMEPAD_NAME_PATTERNS: RegExp[] = [
  /^Microsoft X-Box \d+ pad/i, // Steam Input's emulated Xbox 360 pads — measured "pad 0/1/2..."
  /\bxbox\b/i,
  /\bgamepad\b/i,
  /\bgame\s*controller\b/i,
  /dualshock/i,
  /dualsense/i,
  /nintendo.*(pro controller|joy-con)/i,
  /8bitdo/i,
  // Steam Controller / Steam Virtual Gamepad — but NOT a "Puck". Measured on a Valve Steam
  // Machine (2026-09-0x): "Valve Software Steam Controller Puck" names the physical controller's
  // raw HID/dongle endpoints (8 of them on this box) — Steam Input owns those exclusively, they
  // never emit to us, and opening them is pure waste (a node drained every tick that never has anything). The
  // negative lookahead excludes any name containing "puck" while still matching a real "Steam
  // Controller"/"Steam Virtual Gamepad" name that doesn't say Puck.
  /^(?!.*\bpuck\b).*steam (controller|virtual gamepad)/i,
];

export function isGamepadName(name: string): boolean {
  return GAMEPAD_NAME_PATTERNS.some((re) => re.test(name));
}

export interface SysfsOps {
  /** Names of the eventN directories under /sys/class/input (e.g. "event0", "event256"). */
  listEventDirs(): string[];
  /** Reads that device's name, trimmed; null if the file is missing or unreadable (e.g. the
   *  device vanished between the directory listing and this read — a real race with hotplug). */
  readDeviceName(eventDir: string): string | null;
  /** The device's USB vendor or product id (the 4-hex-digit text in /sys/class/input/eventN/device/id/),
   *  null when missing. Optional: only the test channel reports it, so a sysfs without it is fine. */
  readDeviceId?(eventDir: string, which: 'vendor' | 'product'): string | null;
}

export interface DiscoveredDevice {
  eventName: string; // "event256"
  name: string; // "Microsoft X-Box 360 pad 1"
  devicePath: string; // "/dev/input/event256"
  vendor: string | null; // "045e"
  product: string | null; // "028e"
}

/** Enumerates every input device and returns only the ones that look like a gamepad — ALL of
 *  them, not the first match. Whether "the wrong one" is being fed real input is exactly the bug
 *  this whole module exists to route around, so keyboards/mice are filtered out but every
 *  gamepad-shaped device is kept. */
export function discoverGamepads(ops: SysfsOps): DiscoveredDevice[] {
  const found: DiscoveredDevice[] = [];
  for (const eventName of ops.listEventDirs()) {
    const name = ops.readDeviceName(eventName);
    if (!name || !isGamepadName(name)) continue;
    found.push({
      eventName,
      name,
      devicePath: `/dev/input/${eventName}`,
      vendor: ops.readDeviceId?.(eventName, 'vendor') ?? null,
      product: ops.readDeviceId?.(eventName, 'product') ?? null,
    });
  }
  return found;
}

const EVENT_DIR_RE = /^event\d+$/;

/** Real sysfs-backed implementation, for wiring into the running app (see index.ts in this
 *  directory). Never throws: an unreadable /sys/class/input (shouldn't happen on Linux, but
 *  this whole reader must never be a source of a main-process crash) yields an empty list. */
export function createSysfsOps(): SysfsOps {
  return {
    listEventDirs: () => {
      try {
        return readdirSync('/sys/class/input').filter((d) => EVENT_DIR_RE.test(d));
      } catch {
        return [];
      }
    },
    readDeviceName: (eventDir) => {
      try {
        return readFileSync(`/sys/class/input/${eventDir}/device/name`, 'utf-8').trim();
      } catch {
        return null;
      }
    },
    readDeviceId: (eventDir, which) => {
      try {
        return readFileSync(`/sys/class/input/${eventDir}/device/id/${which}`, 'utf-8').trim() || null;
      } catch {
        return null;
      }
    },
  };
}
