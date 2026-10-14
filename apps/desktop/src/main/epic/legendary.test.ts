// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createLegendaryBackend, LegendaryError } from './legendary';
import { legendaryArgs } from './legendary-contract';

const fake = fileURLToPath(new URL('./__fixtures__/fake-legendary.mjs', import.meta.url));
const account = '0123456789abcdef0123456789abcdef';
const app = 'dc9d2e595d0e4650b35d659f90d41059';
async function setup() {
  const stateRoot = await mkdtemp(join(tmpdir(), 'lk-legendary-'));
  const sha256 = createHash('sha256').update(await readFile(fake)).digest('hex');
  const saved: unknown[] = [];
  const lease = { credentials: { userId: account, accessToken: 'A', refreshToken: 'R', expiresAt: 0 }, displayName: 'Player',
    saveCredentials: async (c: unknown) => { saved.push(c); } };
  const backend = createLegendaryBackend({ backend: { path: fake, sha256, revision: 'legendary-0.21.1' }, python: process.execPath, stateRoot });
  return { stateRoot, backend, lease, saved, o: { lease, signal: new AbortController().signal } };
}
// The backend runs with a scrubbed env, so the fake reads its mode from <account dir>/fake.json.
async function steer(stateRoot: string, control: { mode?: string; save?: string }) {
  await mkdir(join(stateRoot, account), { recursive: true });
  await writeFile(join(stateRoot, account, 'fake.json'), JSON.stringify(control));
}

describe.skipIf(process.platform === 'win32')('createLegendaryBackend', () => {
  it('runs info with an isolated config dir and saves the rotated refresh token', async () => {
    const { backend, saved, o, stateRoot } = await setup();
    const info = await backend.info(app, o);
    expect(info.game.title).toBe('Alan Wake 2');
    expect(saved).toEqual([{ userId: account, accessToken: 'A-rotated', refreshToken: 'R-rotated', expiresAt: Date.parse('2030-01-01T00:00:00.000Z') }]);
    await expect(stat(join(stateRoot, account, 'user.json'))).rejects.toThrow();     // session removed after the lease
    expect((await stat(join(stateRoot, account))).mode & 0o777).toBe(0o700);
  });
  it('saves rotated credentials even when the command fails', async () => {
    const { backend, saved, o, stateRoot } = await setup();
    await steer(stateRoot, { mode: 'fail' });
    await expect(backend.info(app, o)).rejects.toBeInstanceOf(LegendaryError);
    expect(saved).toHaveLength(1);
  });
  it('reports install progress from chunk counts', async () => {
    const { backend, o } = await setup();
    const progress = vi.fn();
    await backend.install(app, '/games', 'AlanWake2', { ...o, progress });
    expect(progress).toHaveBeenLastCalledWith({ writtenBytes: 2, totalBytes: 2 });
  });
  it('fails verify unless Legendary prints the success line', async () => {
    const { backend, o, stateRoot } = await setup();
    await expect(backend.verify(app, o)).resolves.toBeUndefined();
    await steer(stateRoot, { mode: 'corrupt' });
    await expect(backend.verify(app, o)).rejects.toMatchObject({ code: 'verify' });
  });
  it('returns launch parameters and keeps tmp/ for the ownership token', async () => {
    const { backend, o, stateRoot } = await setup();
    const params = await backend.launchParams(app, false, o);
    expect(params.egl_parameters).toContain('-AUTH_PASSWORD=EXCHANGE');
    expect((await stat(join(stateRoot, account, 'tmp'))).isDirectory()).toBe(true);
  });
  it('maps sync-saves status', async () => {
    const { backend, o, stateRoot } = await setup();
    await steer(stateRoot, { save: 'Cloud save for "Alan Wake 2" is newer:' });
    await expect(backend.syncSaves(app, '/p', 'report', o)).resolves.toBe('remote-newer');
  });
  it('refuses a tampered backend file', async () => {
    const { o, stateRoot } = await setup();
    const bad = createLegendaryBackend({ backend: { path: fake, sha256: 'a'.repeat(64), revision: 'legendary-0.21.1' }, python: process.execPath, stateRoot });
    await expect(bad.info(app, o)).rejects.toMatchObject({ code: 'backend' });
  });
  it('sweep removes crash-left sessions only', async () => {
    const { backend, stateRoot } = await setup();
    await mkdir(join(stateRoot, account), { recursive: true });
    await writeFile(join(stateRoot, account, 'user.json'), '{}');
    await writeFile(join(stateRoot, account, 'installed.json'), '{}');
    await writeFile(join(stateRoot, account, 'backend.lock'), '');
    await backend.sweep();
    await expect(stat(join(stateRoot, account, 'user.json'))).rejects.toThrow();
    await expect(stat(join(stateRoot, account, 'backend.lock'))).rejects.toThrow();
    expect((await stat(join(stateRoot, account, 'installed.json'))).isFile()).toBe(true);
  });
  it('refuses a second command while the account lock is held and leaves that lock alone', async () => {
    const { backend, o, stateRoot } = await setup();
    await mkdir(join(stateRoot, account), { recursive: true });
    await writeFile(join(stateRoot, account, 'backend.lock'), '');
    await expect(backend.info(app, o)).rejects.toMatchObject({ code: 'storage' });
    expect((await stat(join(stateRoot, account, 'backend.lock'))).isFile()).toBe(true);
  });
  it('releases the lock and session after success and failure', async () => {
    const { backend, o, stateRoot } = await setup();
    await backend.info(app, o);
    await steer(stateRoot, { mode: 'fail' });
    await backend.info(app, o).catch(() => undefined);
    for (const name of ['backend.lock', 'user.json']) await expect(stat(join(stateRoot, account, name))).rejects.toThrow();
  });
  const gone = async (stateRoot: string) => {
    for (const name of ['backend.lock', 'user.json']) await expect(stat(join(stateRoot, account, name))).rejects.toThrow();
  };
  it('reports credentials and cleans up when saving the rotated session fails', async () => {
    const { backend, lease, o, stateRoot } = await setup();
    lease.saveCredentials = async () => { throw new Error('disk says R-rotated'); };
    const error = await backend.info(app, o).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegendaryError);
    expect(error).toMatchObject({ code: 'credentials', message: expect.not.stringContaining('rotated') });
    await gone(stateRoot);
  });
  it('reports credentials without leaking token text when Legendary garbles user.json', async () => {
    const { backend, saved, o, stateRoot } = await setup();
    await steer(stateRoot, { mode: 'garble' });
    const error = await backend.info(app, o).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'credentials' });
    expect((error as Error).message).not.toContain('LEAKY');
    expect(saved).toHaveLength(0);
    await gone(stateRoot);
  });
  it('reports credentials when Legendary deletes user.json', async () => {
    const { backend, o, stateRoot } = await setup();
    await steer(stateRoot, { mode: 'delete' });
    await expect(backend.launchParams(app, false, o)).rejects.toMatchObject({ code: 'credentials' });
    await gone(stateRoot);
  });
  it('keeps the original error and saves nothing when Legendary never started (missing python)', async () => {
    const { stateRoot, lease, saved, o } = await setup();
    const sha256 = createHash('sha256').update(await readFile(fake)).digest('hex');
    const bad = createLegendaryBackend({ backend: { path: fake, sha256, revision: 'legendary-0.21.1' }, python: join(stateRoot, 'no-such-python'), stateRoot });
    const error = await bad.info(app, o).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegendaryError);
    expect((error as LegendaryError).code).not.toBe('credentials');
    expect(saved).toHaveLength(0);
    expect(lease.credentials.refreshToken).toBe('R');
    await gone(stateRoot);
  });
  it('keeps the cancelled code and cleans up when the signal is already aborted', async () => {
    const { backend, lease, saved, stateRoot } = await setup();
    const controller = new AbortController();
    controller.abort();
    const error = await backend.info(app, { lease, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegendaryError);
    expect((error as LegendaryError).code).not.toBe('credentials');
    expect(saved).toHaveLength(0);
    await gone(stateRoot);
  });
  it('passes the contract argv without -I under the Node override', async () => {
    const { backend, o, stateRoot } = await setup();
    await backend.install(app, '/games', 'AlanWake2', o);
    const args = JSON.parse(await readFile(join(stateRoot, account, 'last-args.json'), 'utf8')) as string[];
    expect(args).toEqual([...legendaryArgs.install(app, '/games', 'AlanWake2')]);
    expect(args[0]).toBe('-y');
    expect(args).not.toContain('-I');
  });
  it('passes the repair-and-update and keep-files uninstall argv inside the isolated config dir', async () => {
    const { backend, o, stateRoot } = await setup();
    await backend.repairAndUpdate(app, o);
    expect(JSON.parse(await readFile(join(stateRoot, account, 'last-args.json'), 'utf8'))).toEqual(legendaryArgs.repairAndUpdate(app));
    await backend.uninstallKeepFiles(app, o);
    expect(JSON.parse(await readFile(join(stateRoot, account, 'last-args.json'), 'utf8'))).toEqual(['-y', 'uninstall', app, '--keep-files']);
  });
  it('passes the child exactly the allowlisted environment', async () => {
    const { backend, o, stateRoot } = await setup();
    process.env.LOADKIT_SECRET = 'sentinel';
    try { await backend.info(app, o); } finally { delete process.env.LOADKIT_SECRET; }
    const keys = JSON.parse(await readFile(join(stateRoot, account, 'last-env.json'), 'utf8')) as string[];
    expect(keys).not.toContain('LOADKIT_SECRET');
    const allowed = ['__CF_USER_TEXT_ENCODING' /* injected by macOS itself */, 'LEGENDARY_CONFIG_PATH', 'PYTHONUNBUFFERED', 'HOME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR'];
    expect(keys.filter(k => !allowed.includes(k))).toEqual([]);
    expect(keys).toEqual(expect.arrayContaining(['LEGENDARY_CONFIG_PATH', 'PYTHONUNBUFFERED']));
  });
});
