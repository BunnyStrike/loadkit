// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getLibraryDeviceId, libraryDeviceName, libraryDeviceIdPath, markThisDevice } from './library-device';
import { installIdPath } from '../telemetry/install-id';

const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
const userData = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'library-device-'));
  roots.push(dir);
  return dir;
};
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

it('mints a v4 uuid on first use and keeps returning it', async () => {
  const dir = await userData();
  const id = getLibraryDeviceId(dir);
  expect(id).toMatch(V4);
  expect(getLibraryDeviceId(dir)).toBe(id);
  expect((await readFile(join(dir, 'loadkit', 'library-device-id'), 'utf8')).trim()).toBe(id);
  expect(libraryDeviceIdPath(dir)).toBe(join(dir, 'loadkit', 'library-device-id'));
});

it('writes through a temp file and leaves nothing else behind', async () => {
  const dir = await userData();
  getLibraryDeviceId(dir);
  expect(await readdir(join(dir, 'loadkit'))).toEqual(['library-device-id']);
});

it('replaces a corrupt or non-uuid file with a fresh id', async () => {
  const dir = await userData();
  await mkdir(join(dir, 'loadkit'), { recursive: true });
  for (const junk of ['', 'not-a-uuid', '{"id":1}', '12345678-1234-1234-1234-123456789012\nextra', '\u0000\u0001']) {
    await writeFile(libraryDeviceIdPath(dir), junk);
    const id = getLibraryDeviceId(dir);
    expect(id, junk).toMatch(V4);
    expect(getLibraryDeviceId(dir)).toBe(id);
  }
});

it('is not the telemetry id or the diagnostics device-id.json, and never writes either', async () => {
  const dir = await userData();
  await mkdir(join(dir, 'loadkit'), { recursive: true });
  const telemetry = '11111111-2222-4333-8444-555555555555';
  await writeFile(installIdPath(dir), telemetry);
  await writeFile(join(dir, 'device-id.json'), '{"id":"x"}');
  const id = getLibraryDeviceId(dir);
  expect(id).not.toBe(telemetry);
  expect(libraryDeviceIdPath(dir)).not.toBe(installIdPath(dir));
  expect(libraryDeviceIdPath(dir)).not.toBe(join(dir, 'device-id.json'));
  expect(await readFile(installIdPath(dir), 'utf8')).toBe(telemetry);
  expect(await readFile(join(dir, 'device-id.json'), 'utf8')).toBe('{"id":"x"}');
});

it('still returns an id when the id cannot be saved', async () => {
  const dir = await userData();
  await writeFile(join(dir, 'loadkit'), 'a file where the folder should be');
  expect(getLibraryDeviceId(dir)).toMatch(V4);
});

it('names the device after the machine, trimmed to the server limit, never empty', () => {
  expect(libraryDeviceName('  steamdeck  ')).toBe('steamdeck');
  expect(libraryDeviceName('x'.repeat(100))).toBe('x'.repeat(64));
  expect(libraryDeviceName('')).toBe('This device');
  expect(libraryDeviceName('   ')).toBe('This device');
  expect(libraryDeviceName('deck\u0000\n\u001b[0m-1')).toBe('deck[0m-1');
  expect(libraryDeviceName('\u0000\n')).toBe('This device');
});

it('marks only the asking device in the account list, from its own id', () => {
  const devices = [{ deviceId: 'a', deviceName: 'Deck' }, { deviceId: 'b', deviceName: 'Steam Machine' }];
  expect(markThisDevice(devices, 'b')).toEqual([{ deviceId: 'a', deviceName: 'Deck', thisDevice: false }, { deviceId: 'b', deviceName: 'Steam Machine', thisDevice: true }]);
  expect(markThisDevice(devices, 'nobody').some((d) => d.thisDevice)).toBe(false);
  expect(devices[0]).not.toHaveProperty('thisDevice'); // the list it was given is not changed
});
