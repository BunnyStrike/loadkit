// @vitest-environment node
import { expect, it } from 'vitest';
import { DEVICE } from './context';
import { addManualGame, probeGame, removeManualGame } from './manual-games';
import { fakeDevice } from './test-support';

const FILE = DEVICE.manualGamesFile;
const other = { id: 'mine', name: 'My game', exec: '/usr/bin/true', args: ['-x'] };
const saved = (d: ReturnType<typeof fakeDevice>) => JSON.parse(d.files.get(FILE)!);

it('registers the probe game beside the games already there, leaving them untouched', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  await addManualGame(d.ssh, FILE, probeGame());
  expect(saved(d)).toEqual([other, probeGame()]);
});

it('the probe game runs the probe script under python and logs to the helper dir', () => {
  expect(probeGame()).toEqual({
    id: 'loadkit-device-suite-probe',
    name: 'Loadkit probe game',
    exec: 'python3',
    args: ['-I', '/tmp/loadkit-device-suite/probe_game.py', '--log', '/tmp/loadkit-device-suite/probe.log'],
  });
});

it('creates the file when there is none', async () => {
  const d = fakeDevice();
  await addManualGame(d.ssh, FILE, probeGame());
  expect(saved(d)).toEqual([probeGame()]);
  expect(d.commands.some((c) => c.startsWith('mkdir -p'))).toBe(true);
});

it('adding twice leaves one probe entry', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([probeGame(), other]) } });
  await addManualGame(d.ssh, FILE, probeGame());
  expect(saved(d)).toEqual([other, probeGame()]);
});

it('removes by id only, keeping every other entry', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([other, probeGame(), { ...other, id: 'two' }]) } });
  await removeManualGame(d.ssh, FILE, probeGame().id);
  expect(saved(d)).toEqual([other, { ...other, id: 'two' }]);
});

it('removing when the file never existed leaves no file behind', async () => {
  const d = fakeDevice();
  await removeManualGame(d.ssh, FILE, probeGame().id);
  expect(d.files.has(FILE)).toBe(false);
});

it('removing the last entry leaves an empty list, which Loadkit reads as no games', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([probeGame()]) } });
  await removeManualGame(d.ssh, FILE, probeGame().id);
  expect(saved(d)).toEqual([]);
});

it('refuses to overwrite a file it cannot parse', async () => {
  const d = fakeDevice({ files: { [FILE]: '{ not json' } });
  await expect(addManualGame(d.ssh, FILE, probeGame())).rejects.toThrow(/manual-games\.json is not a JSON list/);
  await expect(removeManualGame(d.ssh, FILE, 'x')).rejects.toThrow(/not a JSON list/);
  expect(d.files.get(FILE)).toBe('{ not json');
});
