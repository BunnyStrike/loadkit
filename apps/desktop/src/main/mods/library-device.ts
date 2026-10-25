import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Which device is reporting its installed mods to the account. Its own file: NOT telemetry-id (reset
// independently, never tied to an account) and NOT device-id.json (the operator diagnostics id).

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_NAME = 64;

export const libraryDeviceIdPath = (userData: string): string => join(userData, 'loadkit', 'library-device-id');

/** This device's id: a v4 UUID minted on first use. A missing or corrupt file gets a fresh id. When the id
 *  cannot be saved it is still returned (this run reports under it; the next run mints another, and the
 *  abandoned row ages out of the account after 90 days). */
export function getLibraryDeviceId(userData: string): string {
  const path = libraryDeviceIdPath(userData);
  try {
    const stored = readFileSync(path, 'utf8').trim();
    if (V4.test(stored)) return stored;
  } catch { /* missing or unreadable: mint below */ }
  const id = randomUUID();
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, id, { mode: 0o600 });
    renameSync(temp, path);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* nothing more to do */ }
  }
  return id;
}

/** The name the account shows for this device: the machine's hostname, within the server's 1-64 characters. */
export function libraryDeviceName(hostname: string): string {
  // Control characters are dropped first: the account shows this name to the person.
  return hostname.replace(/\p{Cc}/gu, '').trim().slice(0, MAX_NAME).trim() || 'This device';
}

/** The account's devices with the asking device marked, so a page can offer Install on that row only. The mark is made here, never read from the account. */
export function markThisDevice<D extends { deviceId: string }>(devices: D[], thisDeviceId: string): (D & { thisDevice: boolean })[] {
  return devices.map((device) => ({ ...device, thisDevice: device.deviceId === thisDeviceId }));
}
