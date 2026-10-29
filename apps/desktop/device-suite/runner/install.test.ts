// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEVICE } from './context';
import { deployHelperFiles, installCandidate, verifyUnchanged } from './install';
import { fakeDevice } from './test-support';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const scratch = () => mkdtempSync(join(tmpdir(), 'device-suite-install-'));
const original = '/home/deck/Applications/Loadkit-0.1.57-x86_64.AppImage';

function candidate(content = 'candidate-bytes') {
  const dir = scratch();
  const path = join(dir, 'Loadkit-0.1.58-x86_64.AppImage');
  writeFileSync(path, content);
  return path;
}
const device = () => fakeDevice({ files: { [original]: 'old' }, links: { [DEVICE.appLink]: original } });

it('copies under a versioned suite name, checks the sha, and repoints the app link', async () => {
  const d = device();
  const path = candidate();
  const r = await installCandidate(d.ssh, path);
  const expected = `${DEVICE.applicationsDir}/Loadkit-0.1.58-suite-${sha('candidate-bytes').slice(0, 12)}.AppImage`;
  expect(r).toEqual({ previousTarget: original, installedPath: expected, sha256: sha('candidate-bytes') });
  expect(d.files.get(expected)).toBe('candidate-bytes');
  expect(d.links.get(DEVICE.appLink)).toBe(expected);
  expect(d.files.get(original)).toBe('old');
});

it('records what the link pointed at beside the link before repointing it, so a reboot cannot lose it', async () => {
  const d = device();
  const r = await installCandidate(d.ssh, candidate());
  expect(d.files.get(DEVICE.linkRecord)).toBe(original);
  expect(DEVICE.linkRecord).toBe(`${DEVICE.appLink}.device-suite-original`);
  // Written before the link moved: a crash between the two leaves a record of a link that never moved, which is harmless.
  const recorded = d.copies.findIndex((c) => c.remote === DEVICE.linkRecord);
  const repointed = d.commands.findIndex((c) => c.startsWith('ln -sfn'));
  expect(recorded).toBeGreaterThanOrEqual(0);
  expect(repointed).toBeGreaterThanOrEqual(0);
  expect(d.links.get(DEVICE.appLink)).toBe(r.installedPath);
});

it('install refuses when the copied sha differs, and leaves the app link and device alone', async () => {
  const d = device();
  const path = candidate();
  d.corruptCopyOf.add(path);
  await expect(installCandidate(d.ssh, path)).rejects.toThrow(/does not match/);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect([...d.files.keys()]).toEqual([original]);
  expect(d.files.has(DEVICE.linkRecord)).toBe(false);
});

it('refuses to replace an app link that is a real file', async () => {
  const d = fakeDevice({ files: { [DEVICE.appLink]: 'a real AppImage' } });
  await expect(installCandidate(d.ssh, candidate())).rejects.toThrow(/is not a symlink/);
  expect(d.copies).toEqual([]);
});

it('refuses when the link still points at a suite install from a run that did not restore it', async () => {
  const stale = `${DEVICE.applicationsDir}/Loadkit-0.1.57-suite-abcdef123456.AppImage`;
  const d = fakeDevice({ links: { [DEVICE.appLink]: stale } });
  await expect(installCandidate(d.ssh, candidate())).rejects.toThrow(/previous run/);
  expect(d.copies).toEqual([]);
});

it('verifyUnchanged re-checks the installed sha at the end of the run', async () => {
  const d = device();
  const r = await installCandidate(d.ssh, candidate());
  expect(await verifyUnchanged(d.ssh, r)).toBe(true);
  d.files.set(r.installedPath, 'tampered');
  expect(await verifyUnchanged(d.ssh, r)).toBe(false);
  d.files.delete(r.installedPath);
  expect(await verifyUnchanged(d.ssh, r)).toBe(false);
});

it('deploys the helper files and the session-env script, and nothing compiled', async () => {
  const deviceDir = scratch();
  writeFileSync(join(deviceDir, 'helper.py'), 'print(1)');
  writeFileSync(join(deviceDir, 'probe_game.py'), 'print(2)');
  writeFileSync(join(deviceDir, 'stale.pyc'), 'x');
  // test-only code stays on the Mac
  writeFileSync(join(deviceDir, 'test_pads.py'), 'x');
  writeFileSync(join(deviceDir, 'fake_guard_deps.py'), 'x');
  mkdirSync(join(deviceDir, '__pycache__'));
  const sessionEnv = join(scratch(), 'session-env.sh');
  writeFileSync(sessionEnv, '#!/bin/bash');
  const d = fakeDevice();
  await deployHelperFiles(d.ssh, { deviceDir, sessionEnvScript: sessionEnv });
  const dir = DEVICE.helperDir;
  expect(d.files.get(`${dir}/helper.py`)).toBe('print(1)');
  expect(d.files.get(`${dir}/probe_game.py`)).toBe('print(2)');
  expect(d.files.get(`${dir}/session-env.sh`)).toBe('#!/bin/bash');
  expect([...d.files.keys()].some((k) => k.includes('pyc') || k.includes('__pycache__'))).toBe(false);
  expect([...d.files.keys()].some((k) => k.includes('test_') || k.includes('fake_guard_deps'))).toBe(false);
});

it('fails clearly when the device helper directory is missing', async () => {
  const d = fakeDevice();
  await expect(
    deployHelperFiles(d.ssh, { deviceDir: join(scratch(), 'nope'), sessionEnvScript: '/x' }),
  ).rejects.toThrow(/device helper files not found at .*nope/);
  expect(d.copies).toEqual([]);
});
