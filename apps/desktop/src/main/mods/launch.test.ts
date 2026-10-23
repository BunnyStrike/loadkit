import { expect, it } from 'vitest';
import { windowsRoute } from './launch';
import { THEY_HUNGER } from './they-hunger';
import { digest } from '../apply/mod-files';
import type { ModInstallation } from './installation';
it('requires exact release, engine, build and x86 PE evidence before selecting Windows', () => {
  const install = { buildId: '123' } as ModInstallation,
    engine = Buffer.alloc(128);
  engine.write('MZ');
  engine.writeUInt32LE(64, 0x3c);
  engine.write('PE\0\0', 64);
  engine.writeUInt16LE(0x14c, 68);
  const record = {
    releaseSha256: THEY_HUNGER.archive.sha256,
    engineSha256: digest(engine),
    buildId: '123',
    evidenceId: 'synthetic-fixture-only',
  };
  expect(windowsRoute(install, THEY_HUNGER, engine, []).supported).toBe(false);
  expect(windowsRoute(install, THEY_HUNGER, engine, [record]).supported).toBe(true);
  expect(windowsRoute({ ...install, buildId: '124' }, THEY_HUNGER, engine, [record]).supported).toBe(false);
  expect(
    windowsRoute(install, THEY_HUNGER, engine, [{ ...record, releaseSha256: '0'.repeat(64) }]).supported,
  ).toBe(false);
  engine.writeUInt16LE(0x8664, 68);
  expect(
    windowsRoute(install, THEY_HUNGER, engine, [{ ...record, engineSha256: digest(engine) }]).supported,
  ).toBe(false);
});

it('derives They Hunger’s 4:3 mode from the screen: TV, Steam Deck and unknown', async () => {
  const { modDisplayMode } = await import('./launch');
  const { THEY_HUNGER } = await import('./they-hunger');
  expect(modDisplayMode(THEY_HUNGER, { width: 3840, height: 2160 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1280, height: 800 })).toEqual({ width: 1066, height: 800 });
  expect(modDisplayMode(THEY_HUNGER, null)).toEqual({ width: 1066, height: 800 });
  expect(modDisplayMode(THEY_HUNGER, { width: 1080, height: 1920 })).toEqual({ width: 1080, height: 810 });
  expect(modDisplayMode(THEY_HUNGER, { width: 3440, height: 1440 })).toEqual({ width: 1440, height: 1080 });
  expect(modDisplayMode(THEY_HUNGER, { width: 10, height: 1 })).toEqual({ width: 640, height: 480 });
  expect(modDisplayMode({ ...THEY_HUNGER, display: undefined }, { width: 1280, height: 800 })).toBeUndefined();
});
