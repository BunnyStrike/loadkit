// @vitest-environment node
import { mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContentChangedError, verifyEpicInstall } from './verify-install';

function pe() { const b = Buffer.alloc(256); b.write('MZ', 0, 'binary'); b.writeUInt32LE(0x80, 0x3c); b.write('PE\0\0', 0x80, 'binary'); b.writeUInt16LE(0x8664, 0x84); return b; }
async function job() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'lk-epic-verify-')));
  await writeFile(join(dir, 'AlanWake2.exe'), pe());
  await writeFile(join(dir, 'notpe.exe'), Buffer.from('hello'));
  return { dir, job: { id: 'j', identity: { store: 'epic', installDir: dir, buildId: '1.2.10' } } as never };
}
const rec = (dir: string, over = {}) => ({ install_path: dir, executable: 'AlanWake2.exe', version: '1.2.10', platform: 'Windows', ...over });
describe('verifyEpicInstall', () => {
  it('returns a umu launch route for a matching Windows executable', async () => {
    const { dir, job: j } = await job();
    expect(await verifyEpicInstall(j, rec(dir))).toEqual({ kind: 'umu', executable: join(dir, 'AlanWake2.exe'), args: [], workingDir: dir, confidence: 'not-launched' });
  });
  it('flags content-changed when installed version differs', async () => {
    const { dir, job: j } = await job();
    await expect(verifyEpicInstall(j, rec(dir, { version: '1.2.11' }))).rejects.toBeInstanceOf(ContentChangedError);
  });
  it('refuses an executable outside the install folder', async () => {
    const { dir, job: j } = await job();
    await expect(verifyEpicInstall(j, rec(dir, { executable: '../evil.exe' }))).rejects.toThrow(/outside/);
  });
  it('refuses a symlink inside the install that points outside it', async () => {
    const { dir, job: j } = await job();
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'lk-epic-outside-')));
    await writeFile(join(outside, 'evil.exe'), pe());
    await symlink(join(outside, 'evil.exe'), join(dir, 'link.exe'));
    await expect(verifyEpicInstall(j, rec(dir, { executable: 'link.exe' }))).rejects.toThrow(/outside/);
  });
  it('refuses a missing record, other path, non-Windows platform, non-PE file and non-canonical dir', async () => {
    const { dir, job: j } = await job();
    await expect(verifyEpicInstall(j, null)).rejects.toThrow(/not installed/);
    await expect(verifyEpicInstall(j, rec(dir, { install_path: `${dir}x` }))).rejects.toThrow(/location changed/);
    await expect(verifyEpicInstall(j, rec(dir, { platform: 'Mac' }))).rejects.toThrow(/could not be verified/);
    await expect(verifyEpicInstall(j, rec(dir, { executable: 'notpe.exe' }))).rejects.toThrow(/could not be verified/);
    const odd = { id: 'j', identity: { store: 'epic', installDir: `${dir}/.`, buildId: '1.2.10' } } as never;
    await expect(verifyEpicInstall(odd, rec(`${dir}/.`))).rejects.toThrow(/location changed/);
  });
});
