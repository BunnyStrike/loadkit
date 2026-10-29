// @vitest-environment node
import { expect, it } from 'vitest';
import { DEVICE } from './context';
import { probeGame } from './manual-games';
import { clearStaleState } from './stale';
import { fakeDevice, FAKE_BOOT_ID } from './test-support';

const original = '/home/deck/Applications/Loadkit-0.1.57-x86_64.AppImage';
const stale = `${DEVICE.applicationsDir}/Loadkit-0.1.58-suite-abcdef123456.AppImage`;
const mine = { id: 'mine', name: 'Mine', exec: '/bin/true' };

it('does nothing, and says nothing, on a device a run left clean', async () => {
  const d = fakeDevice({ files: { [original]: 'old', [DEVICE.manualGamesFile]: JSON.stringify([mine]) }, links: { [DEVICE.appLink]: original } });
  const before = [...d.files.entries()];
  expect(await clearStaleState(d.ssh)).toEqual({ ok: true, notes: [] });
  expect([...d.files.entries()]).toEqual(before);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect(d.commands.some((c) => c.startsWith('rm ') || c.startsWith('ln '))).toBe(false);
});

it('clears the flag files a run left (a crash, a power cut), whatever boot they are from, and says so', async () => {
  const d = fakeDevice({ files: { [DEVICE.flagFile]: 'a-boot-that-is-gone\n', [DEVICE.noLaunchFile]: `${FAKE_BOOT_ID}\n` }, links: { [DEVICE.appLink]: original } });
  const r = await clearStaleState(d.ssh);
  expect(d.files.has(DEVICE.flagFile)).toBe(false);
  expect(d.files.has(DEVICE.noLaunchFile)).toBe(false);
  expect(r.ok).toBe(true);
  const notes = (r as { notes: string[] }).notes.join('\n');
  expect(notes).toContain('test-channel');
  expect(notes).toContain('test-channel-no-launch');
});

it('removes a probe game entry a crashed run left in manual-games.json and keeps James\'s games', async () => {
  const d = fakeDevice({ files: { [DEVICE.manualGamesFile]: JSON.stringify([mine, probeGame()]) }, links: { [DEVICE.appLink]: original } });
  const r = await clearStaleState(d.ssh);
  expect(JSON.parse(d.files.get(DEVICE.manualGamesFile)!)).toEqual([mine]);
  expect((r as { notes: string[] }).notes.join('\n')).toMatch(/probe game/);
});

it('puts a link left on a suite build back to what the link record says, removes the record and the stale build, and says so', async () => {
  const d = fakeDevice({ files: { [original]: 'old', [stale]: 'candidate', [DEVICE.linkRecord]: original }, links: { [DEVICE.appLink]: stale } });
  const r = await clearStaleState(d.ssh);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect(d.files.has(DEVICE.linkRecord)).toBe(false);
  expect(d.files.has(stale)).toBe(false);
  expect(d.files.get(original)).toBe('old');
  expect((r as { notes: string[] }).notes.join('\n')).toContain(stale);
});

it('without a record, the standard install is where the link goes', async () => {
  const d = fakeDevice({ files: { [DEVICE.defaultLinkTarget]: 'standard', [stale]: 'candidate' }, links: { [DEVICE.appLink]: stale } });
  const r = await clearStaleState(d.ssh);
  expect(d.links.get(DEVICE.appLink)).toBe(DEVICE.defaultLinkTarget);
  expect((r as { notes: string[] }).notes.join('\n')).toMatch(/standard install/);
});

it('a record that names something unusable (a suite build, a file outside ~/Applications, a missing file) is not trusted', async () => {
  for (const bad of [stale, '/etc/passwd', `${DEVICE.applicationsDir}/gone.AppImage`, '']) {
    const d = fakeDevice({ files: { [DEVICE.defaultLinkTarget]: 'standard', [stale]: 'candidate', [DEVICE.linkRecord]: bad, ...(bad === '/etc/passwd' ? { [bad]: 'x' } : {}) }, links: { [DEVICE.appLink]: stale } });
    await clearStaleState(d.ssh);
    expect(d.links.get(DEVICE.appLink), bad).toBe(DEVICE.defaultLinkTarget);
  }
});

it('refuses, changing nothing, when there is no telling what the link was', async () => {
  const d = fakeDevice({ files: { [stale]: 'candidate' }, links: { [DEVICE.appLink]: stale } });
  const r = await clearStaleState(d.ssh);
  expect(r).toEqual({ ok: false, reason: expect.stringContaining(DEVICE.appLink) });
  expect((r as { reason: string }).reason).toContain(stale);
  expect(d.links.get(DEVICE.appLink)).toBe(stale);
  expect(d.files.get(stale)).toBe('candidate');
});

it('a link record beside a link that is fine is a leftover and goes', async () => {
  const d = fakeDevice({ files: { [original]: 'old', [DEVICE.linkRecord]: original }, links: { [DEVICE.appLink]: original } });
  const r = await clearStaleState(d.ssh);
  expect(d.files.has(DEVICE.linkRecord)).toBe(false);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect((r as { notes: string[] }).notes.join('\n')).toMatch(/link record/);
});

it('never deletes a stale build that is not exactly a suite build under ~/Applications', async () => {
  const odd = `${DEVICE.applicationsDir}/Loadkit-0.1.58-suite-notahash.AppImage`;
  const d = fakeDevice({ files: { [original]: 'old', [odd]: 'keep', [DEVICE.linkRecord]: original }, links: { [DEVICE.appLink]: odd } });
  await clearStaleState(d.ssh);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect(d.files.get(odd)).toBe('keep');
});

it('a link that is not a symlink is left for the install to refuse', async () => {
  const d = fakeDevice({ files: { [DEVICE.appLink]: 'a real AppImage' } });
  expect(await clearStaleState(d.ssh)).toEqual({ ok: true, notes: [] });
  expect(d.files.get(DEVICE.appLink)).toBe('a real AppImage');
});
