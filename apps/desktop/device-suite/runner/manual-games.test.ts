// @vitest-environment node
import { expect, it } from 'vitest';
import { DEVICE } from './context';
import { addManualGame, PROBE_LOG, probeGame, removeManualGame, resetProbeLog } from './manual-games';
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
  // Loadkit checks the executable exists before it spawns a manual game (launchManualGame), so a bare
  // `python3` is "missing-executable" and the tile says Couldn't launch: it must be a path.
  expect(probeGame()).toEqual({
    id: 'loadkit-device-suite-probe',
    name: 'Loadkit probe game',
    exec: '/usr/bin/python3',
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

it('removing the last entry of a file that had other contents leaves an empty list, which Loadkit reads as no games', async () => {
  // The file was there before the run (so there is a backup of it), and was empty.
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([]) } });
  await addManualGame(d.ssh, FILE, probeGame());
  await removeManualGame(d.ssh, FILE, probeGame().id);
  expect(saved(d)).toEqual([]);
});

it('a manual-games.json the run created is removed again when it holds nothing but the probe: an absent file stays absent', async () => {
  const d = fakeDevice();
  await addManualGame(d.ssh, FILE, probeGame());
  expect(d.files.has(FILE)).toBe(true);
  expect(await removeManualGame(d.ssh, FILE, probeGame().id)).toBe(true);
  expect(d.files.has(FILE)).toBe(false);
  expect(d.files.has(`${FILE}.device-suite-backup`)).toBe(false);
});

it('removes the backup once the restored file matches it, and keeps one that no longer does', async () => {
  const backup = `${FILE}.device-suite-backup`;
  const matched = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  await addManualGame(matched.ssh, FILE, probeGame());
  await removeManualGame(matched.ssh, FILE, probeGame().id);
  expect(saved(matched)).toEqual([other]);
  expect(matched.files.has(backup)).toBe(false);
  // The list changed during the run (James added a game): what was backed up is no longer what the file holds.
  const changed = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  await addManualGame(changed.ssh, FILE, probeGame());
  changed.files.set(FILE, JSON.stringify([other, probeGame(), { ...other, id: 'new' }]));
  await removeManualGame(changed.ssh, FILE, probeGame().id);
  expect(saved(changed)).toEqual([other, { ...other, id: 'new' }]);
  expect(JSON.parse(changed.files.get(backup)!)).toEqual([other]);
});

it('says whether it removed anything', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  expect(await removeManualGame(d.ssh, FILE, probeGame().id)).toBe(false);
  expect(await removeManualGame(fakeDevice().ssh, FILE, probeGame().id)).toBe(false);
});

it('refuses to overwrite a file it cannot parse', async () => {
  const d = fakeDevice({ files: { [FILE]: '{ not json' } });
  await expect(addManualGame(d.ssh, FILE, probeGame())).rejects.toThrow(/manual-games\.json is not a JSON list/);
  await expect(removeManualGame(d.ssh, FILE, 'x')).rejects.toThrow(/not a JSON list/);
  expect(d.files.get(FILE)).toBe('{ not json');
});

it('replaces the file atomically: a temp file beside it, then a move', async () => {
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  await addManualGame(d.ssh, FILE, probeGame());
  expect(d.copies.map((c) => c.remote)).toEqual([`${FILE}.device-suite-tmp`]);
  expect(d.commands.some((c) => c.startsWith('mv -f'))).toBe(true);
  expect(d.files.has(`${FILE}.device-suite-tmp`)).toBe(false);
});

it('backs the file up once before the first change, and never overwrites that backup', async () => {
  const backup = `${FILE}.device-suite-backup`;
  const d = fakeDevice({ files: { [FILE]: JSON.stringify([other]) } });
  await addManualGame(d.ssh, FILE, probeGame());
  expect(JSON.parse(d.files.get(backup)!)).toEqual([other]);
  // Adding again (a second run that did not clean up, or a retry) leaves the first backup alone.
  d.files.set(FILE, JSON.stringify([{ ...other, id: 'edited' }, probeGame()]));
  await addManualGame(d.ssh, FILE, probeGame());
  expect(JSON.parse(d.files.get(backup)!)).toEqual([other]);
});

it('makes no backup when there was no file, and leaves a file with no such entry untouched', async () => {
  const d = fakeDevice();
  await addManualGame(d.ssh, FILE, probeGame());
  expect(d.files.has(`${FILE}.device-suite-backup`)).toBe(false);
  const untouched = fakeDevice({ files: { [FILE]: '[ { "id": "mine", "name": "My game", "exec": "/usr/bin/true" } ]' } });
  await removeManualGame(untouched.ssh, FILE, probeGame().id);
  expect(untouched.copies).toEqual([]);
  expect(untouched.files.get(FILE)).toContain('[ {');
});

it('the probe game logs to PROBE_LOG, the file the helper reads', () => {
  expect(PROBE_LOG).toBe(`${DEVICE.helperDir}/probe.log`);
  expect(probeGame().args).toContain(PROBE_LOG);
});

it('empties an earlier boot\'s probe log (its `at` values are on another clock), creating the file and folder when absent', async () => {
  const d = fakeDevice({ files: { [PROBE_LOG]: '{"at": 12.5, "button": "a", "instance": 1}\n' } });
  await resetProbeLog(d.ssh);
  expect(d.files.get(PROBE_LOG)).toBe('');
  const fresh = fakeDevice();
  await resetProbeLog(fresh.ssh);
  expect(fresh.files.get(PROBE_LOG)).toBe('');
  expect(fresh.commands[0]).toMatch(/^mkdir -p /);
});
