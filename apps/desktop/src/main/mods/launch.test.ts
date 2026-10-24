import { expect, it } from 'vitest';
import { displayPlan, matchTestedSetup, windowsRoute } from './launch';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import { FAKE_MOD } from './__fixtures__/fake-mod';
import { digest } from '../apply/mod-files';
import type { ModInstallation } from './installation';
const SHA = (c: string) => c.repeat(64);
const HUNGER_TESTED = THEY_HUNGER.tested[0];
const observedHunger = {
  archiveSha256: HUNGER_TESTED.archiveSha256,
  engineSha256: HUNGER_TESTED.engineSha256,
  baseBuildId: HUNGER_TESTED.baseBuildId,
  proton: HUNGER_TESTED.proton,
};
it('keeps They Hunger’s tested setup exactly as recorded on the Steam Machine', () => {
  expect(HUNGER_TESTED).toMatchObject({
    archiveSha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
    engineSha256: 'be7c061a2d36a3517c98412a06642f98985ab746e3d65c8d105d25b6ac77369c',
    baseBuildId: '15961492',
    proton: { name: 'proton_11', appId: '4628710' },
    evidenceId: 'steamos-proton11-hl15961492-2026-10-22',
  });
});
it('calls an exact match tested, with the evidence it matched', () => {
  expect(matchTestedSetup(THEY_HUNGER, observedHunger)).toEqual({ tested: true, evidenceId: 'steamos-proton11-hl15961492-2026-10-22' });
});
it('names what differs from the nearest tested setup, one thing at a time', () => {
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, proton: { name: 'proton_10', appId: '3658110' } })).toEqual({ tested: false, differs: ['Proton version'] });
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, proton: { name: 'proton_11', appId: '1' } })).toEqual({ tested: false, differs: ['Proton version'] });
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, baseBuildId: '16000000' })).toEqual({ tested: false, differs: ['Half-Life version'] });
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, engineSha256: SHA('e') })).toEqual({ tested: false, differs: ['Half-Life version'] });
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, archiveSha256: SHA('a') })).toEqual({ tested: false, differs: ['mod files'] });
  expect(matchTestedSetup(THEY_HUNGER, { archiveSha256: SHA('a'), engineSha256: SHA('e'), baseBuildId: '1', proton: { name: 'x', appId: '2' } })).toEqual({
    tested: false,
    differs: ['mod files', 'Half-Life version', 'Proton version'],
  });
});
it('matches any tested entry, and reports against the closest one when none match', () => {
  const older = { ...HUNGER_TESTED, evidenceId: 'older', baseBuildId: '1', proton: { name: 'proton_9', appId: '2805730' } };
  const release = { tested: [HUNGER_TESTED, older] };
  expect(matchTestedSetup(release, { ...observedHunger, baseBuildId: '1', proton: older.proton })).toEqual({ tested: true, evidenceId: 'older' });
  expect(matchTestedSetup(release, { ...observedHunger, archiveSha256: SHA('a'), baseBuildId: '1', proton: older.proton })).toEqual({ tested: false, differs: ['mod files'] });
});
it('lists all three differences when nothing was tested', () => {
  expect(matchTestedSetup(FAKE_MOD, observedHunger)).toEqual({ tested: false, differs: ['mod files', 'Half-Life version', 'Proton version'] });
});
it('has no Proton to compare on Windows, where nothing is recorded', () => {
  expect(matchTestedSetup(THEY_HUNGER, { ...observedHunger, proton: null })).toEqual({ tested: false, differs: ['mod files', 'Half-Life version'] });
});

function pe(machine: number): Buffer {
  const engine = Buffer.alloc(128);
  engine.write('MZ');
  engine.writeUInt32LE(64, 0x3c);
  engine.write('PE\0\0', 64);
  engine.writeUInt16LE(machine, 68);
  return engine;
}
it('plays on Windows with any x86 engine, tested or not, and refuses engines that cannot load x86 mod libraries', () => {
  const install = { buildId: '123' } as ModInstallation;
  const engine = pe(0x14c);
  expect(windowsRoute(install, FAKE_MOD, engine)).toMatchObject({
    supported: true,
    kind: 'windows-goldsrc',
    engineSha256: digest(engine),
    tested: { tested: false, differs: ['mod files', 'Half-Life version'] },
  });
  expect(windowsRoute(install, FAKE_MOD, pe(0x8664)).supported).toBe(false);
  expect(windowsRoute(install, FAKE_MOD, Buffer.from('\x7fELF native engine')).supported).toBe(false);
});

it('derives They Hunger’s 4:3 mode from the screen: TV, Steam Deck and unknown', async () => {
  const { modDisplayMode } = await import('./launch');
  const { THEY_HUNGER } = await import('./__fixtures__/they-hunger');
  expect(modDisplayMode(THEY_HUNGER, { width: 3840, height: 2160 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1280, height: 800 })).toEqual({ width: 1066, height: 800 });
  expect(modDisplayMode(THEY_HUNGER, null)).toEqual({ width: 1066, height: 800 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1080, height: 1920 })).toEqual({ width: 1080, height: 810 });
  expect(modDisplayMode(THEY_HUNGER, { width: 3440, height: 1440 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 10, height: 1 })).toEqual({ width: 640, height: 480 });
  expect(modDisplayMode({ ...THEY_HUNGER, display: undefined }, { width: 1280, height: 800 })).toBeUndefined();
});

it('derives each mod\'s own launch shape from the screen: 16:10 and 16:9 as well as 4:3', async () => {
  const { modDisplayMode } = await import('./launch');
  const sixteenTen = { aspect: '16:10' as const, maxHeight: 900, restoreAfterExit: false };
  expect(modDisplayMode({ display: sixteenTen }, { width: 3840, height: 2160 })).toEqual({ width: 1440, height: 900 });
  expect(modDisplayMode({ display: sixteenTen }, { width: 1280, height: 800 })).toEqual({ width: 1280, height: 800 });
  expect(modDisplayMode({ display: sixteenTen }, null)).toEqual({ width: 1280, height: 800 });
  expect(modDisplayMode({ display: { aspect: '16:9', maxHeight: 1080, restoreAfterExit: true } }, { width: 1366, height: 768 })).toEqual({ width: 1364, height: 768 });
  expect(modDisplayMode({ display: { aspect: '16:9', maxHeight: 720, restoreAfterExit: true } }, { width: 3840, height: 2160 })).toEqual({ width: 1280, height: 720 });
  expect(modDisplayMode({}, { width: 1280, height: 800 })).toBeUndefined();
});

it('restores the base game’s display only when the release asks for it, and only on the Steam route', () => {
  const screen = { width: 3840, height: 2160 };
  expect(displayPlan(THEY_HUNGER, 'steam-proton', screen)).toEqual({ mode: { width: 1440, height: 1080 }, restore: true });
  expect(displayPlan(FAKE_MOD, 'steam-proton', screen)).toEqual({ mode: { width: 1440, height: 900 }, restore: false });
  expect(displayPlan(THEY_HUNGER, 'windows-goldsrc', screen).restore).toBe(false);
  expect(displayPlan({ ...THEY_HUNGER, display: undefined }, 'steam-proton', screen)).toEqual({ mode: undefined, restore: false });
});
