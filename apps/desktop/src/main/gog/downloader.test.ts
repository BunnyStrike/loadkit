// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGogDownloader, gogProgress, recoverOrphanedGogLogins, runGogCommand } from './downloader';
import { GOGDL_REVISION, gogDiscoveryArgs } from './preflight';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() { const dir = await mkdtemp(join(tmpdir(), 'gog-runner-test-')); dirs.push(dir); return dir; }
const credentials = { accessToken: 'PRIVATE_ACCESS', refreshToken: 'PRIVATE_REFRESH', userId: '42', expiresAt: Date.now() + 3600000 };
const request = {
  game: { store: 'gog', id: '123', buildId: 'build-1', os: 'macos', arch: 'arm64' },
  host: { os: 'macos', arch: 'arm64' }, ownership: 'current', backend: { revision: GOGDL_REVISION, available: true },
  runtime: { kind: 'native', available: true, provisionable: false }, libraryRoot: '/tmp/My Games', language: 'en-US',
};
it('discovers the current build without allowing gogdl to choose a fallback during download', () => {
  const args = gogDiscoveryArgs({ gameId: '123', host: { os: 'macos' }, contentOs: 'macos', libraryRoot: '/tmp/My Games' }, '/tmp/auth.json');
  expect(args).toEqual(['--auth-config-path', '/tmp/auth.json', 'info', '123', '--platform', 'osx', '--skip-dlcs']);
  expect(args).not.toContain('--build');
  expect(gogDiscoveryArgs({ gameId: '123', host: { os: 'linux' }, contentOs: 'windows', libraryRoot: '/tmp/Games' }, '/tmp/auth.json'))
    .toContain('windows');
  expect(() => gogDiscoveryArgs({ gameId: '../123', host: { os: 'macos' }, contentOs: 'macos', libraryRoot: '/tmp/My Games' }, '/tmp/auth.json')).toThrow();
});
it('extracts numeric progress only and rejects invalid counters', () => {
  expect(gogProgress('[PROGRESS] INFO: = Progress: 50.00 10/20, Running for: 00:01:00')).toEqual({ writtenBytes: 10, totalBytes: 20 });
  for (const value of ['Bearer PRIVATE_ACCESS', '[PROGRESS] = Progress: 100 21/20,', '[PROGRESS] = Progress: 0 0/0,']) expect(gogProgress(value)).toBeNull();
});
it('handles split progress without exposing raw output and uses isolated credentials/config', async () => {
  const dir = await fixture(), script = join(dir, 'fixture.cjs');
  await writeFile(script, `const fs=require('fs');const a=process.argv.slice(2);const p=a[a.indexOf('--auth-config-path')+1];const auth=JSON.parse(fs.readFileSync(p));if(!auth['46899977096215655'])process.exit(8);if(process.env.PRIVATE_ENV)process.exit(9);if(!process.env.GOGDL_CONFIG_PATH)process.exit(10);process.stderr.write('PRIVATE_ACCESS\\n[PROGRESS] INFO: = Pro');setTimeout(()=>{process.stderr.write('gress: 50.00 5/10, Running for: 00:00:01\\n');process.stdout.write(JSON.stringify({buildId:'build-1',folder_name:'Game',dependencies:[]}));},20);`);
  const sha256 = createHash('sha256').update(await readFile(process.execPath)).digest('hex');
  const backend = createGogDownloader({ executable: process.execPath, sha256, revision: GOGDL_REVISION, prefixArgs: [script] }, dir);
  const progress: unknown[] = [], jobId = randomUUID();
  const previous = process.env.PRIVATE_ENV; process.env.PRIVATE_ENV = 'PRIVATE_ENV_VALUE';
  try {
    const result = await backend.info({ jobId, request, credentials, signal: new AbortController().signal, saveCredentials: async () => {}, progress: value => progress.push(value) });
    expect(result).toMatchObject({ buildId: 'build-1' });
    expect(progress).toEqual([{ writtenBytes: 5, totalBytes: 10 }]);
    expect((await readdir(join(dir, jobId))).filter(name => name.startsWith('auth-'))).toEqual([]);
  } finally { if (previous === undefined) delete process.env.PRIVATE_ENV; else process.env.PRIVATE_ENV = previous; }
});
it('persists token rotation even on a failed subprocess and deletes transient auth', async () => {
  const dir = await fixture(), script = join(dir, 'rotate.cjs'), jobId = randomUUID();
  await writeFile(script, `const fs=require('fs');const p=process.argv[process.argv.indexOf('--auth-config-path')+1];const a=JSON.parse(fs.readFileSync(p));a['46899977096215655'].refresh_token='ROTATED';fs.writeFileSync(p,JSON.stringify(a));process.stderr.write('SECRET_URL');process.exit(2);`);
  const sha256 = createHash('sha256').update(await readFile(process.execPath)).digest('hex');
  const backend = createGogDownloader({ executable: process.execPath, sha256, revision: GOGDL_REVISION, prefixArgs: [script] }, dir);
  const saved: unknown[] = [];
  await expect(backend.download({ jobId, request, credentials, signal: new AbortController().signal, saveCredentials: async value => { saved.push(value); } })).rejects.toMatchObject({ code: 'failed' });
  expect(saved).toMatchObject([{ refreshToken: 'ROTATED', userId: '42' }]);
  expect(await readdir(join(dir, jobId))).toEqual([]);
});
it('refuses an artifact with an incorrect digest before spawning', async () => {
  const dir = await fixture();
  const backend = createGogDownloader({ executable: process.execPath, sha256: '0'.repeat(64), revision: GOGDL_REVISION }, dir);
  await expect(backend.info({ jobId: randomUUID(), request, credentials, signal: new AbortController().signal, saveCredentials: async () => {} })).rejects.toMatchObject({ code: 'backend' });
  expect(await readdir(dir)).toEqual([]);
});
it('stops a real subprocess on cancellation without leaking its output', async () => {
  const abort = new AbortController();
  const running = runGogCommand({ executable: process.execPath, args: ['-e', "process.stderr.write('SECRET');setInterval(()=>{},1000)"], env: {}, signal: abort.signal, timeoutMs: 5000, capture: false });
  setTimeout(() => abort.abort(), 50);
  await expect(running).rejects.toMatchObject({ code: 'cancelled' });
});
it('reports missing backend, deadline and oversized metadata with fixed errors', async () => {
  const command = { executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], env: {}, signal: new AbortController().signal, timeoutMs: 30, capture: true };
  await expect(runGogCommand({ ...command, executable: '/does-not-exist/gogdl' })).rejects.toMatchObject({ code: 'backend' });
  await expect(runGogCommand(command)).rejects.toMatchObject({ code: 'timeout' });
  await expect(runGogCommand({ ...command, timeoutMs: 5000, args: ['-e', "process.stdout.write('x'.repeat(5*1024*1024))"] })).rejects.toMatchObject({ code: 'output' });
});
it('recovers crash-left credentials only after the recorded process group has exited', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdir } = await import('node:fs/promises');
  const dir = await fixture(), jobId = randomUUID(), root = join(dir, jobId), auth = join(root, 'auth-fixture');
  await mkdir(auth, { recursive: true });
  const exited = spawnSync(process.execPath, ['-e', '']);
  await writeFile(join(root, 'backend.lock'), JSON.stringify({ pid: exited.pid }));
  await writeFile(join(auth, 'credentials.json'), JSON.stringify({ '46899977096215655': { access_token: 'ROTATED_ACCESS', refresh_token: 'ROTATED_REFRESH', user_id: '42', loginTime: Date.now()/1000, expires_in: 3600 } }));
  const backend = createGogDownloader({ executable: process.execPath, sha256: '0'.repeat(64), revision: GOGDL_REVISION }, dir);
  await expect(backend.recover(jobId, 'different-account', async () => {})).rejects.toMatchObject({ code: 'credentials' });
  const saved: unknown[] = [];
  await backend.recover(jobId, '42', async value => { saved.push(value); });
  expect(saved).toMatchObject([{ userId: '42', refreshToken: 'ROTATED_REFRESH' }]);
  expect(await readdir(root)).toEqual([]);
});
it('keeps an ambiguous startup lock instead of risking concurrent writes', async () => {
  const { mkdir } = await import('node:fs/promises');
  const dir = await fixture(), jobId = randomUUID(), root = join(dir, jobId);
  await mkdir(root);
  await writeFile(join(root, 'backend.lock'), JSON.stringify({ pid: null }));
  const backend = createGogDownloader({ executable: process.execPath, sha256: '0'.repeat(64), revision: GOGDL_REVISION }, dir);
  await expect(backend.recover(jobId, '42', async () => {})).rejects.toMatchObject({ code: 'storage' });
  expect(await readdir(root)).toEqual(['backend.lock']);
});
it('escalates cancellation for a subprocess that ignores TERM', async () => {
  const abort = new AbortController();
  const running = runGogCommand({ executable: process.execPath,
    args: ['-e', "process.on('SIGTERM',()=>{});process.stderr.write('[PROGRESS] INFO: = Progress: 0 0/1, ready\\n');setInterval(()=>{},1000)"],
    env: {}, signal: abort.signal, timeoutMs: 10000, capture: false, progress: () => abort.abort(),
  });
  await expect(running).rejects.toMatchObject({ code: 'cancelled' });
}, 15000);

describe('logins left by a crash during a build lookup', () => {
  const login = (user: string, refresh = 'ROTATED') => JSON.stringify({ '46899977096215655': { access_token: 'A', refresh_token: refresh, user_id: user, loginTime: Date.now() / 1000, expires_in: 3600 } });
  async function leftover(dir: string, options: { lock?: unknown; content?: string; lockAgeMs?: number }) {
    const id = randomUUID(), root = join(dir, id);
    await mkdir(join(root, 'auth-Ab1'), { recursive: true });
    if (options.lock !== undefined) {
      await writeFile(join(root, 'backend.lock'), JSON.stringify(options.lock));
      if (options.lockAgeMs) { const then = new Date(Date.now() - options.lockAgeMs); await utimes(join(root, 'backend.lock'), then, then); }
    }
    await writeFile(join(root, 'auth-Ab1', 'credentials.json'), options.content ?? login('42'));
    return id;
  }
  const exited = () => ({ pid: spawnSync(process.execPath, ['-e', '']).pid });

  it('gives the connected account its rotated login back and deletes every orphaned login file', async () => {
    const dir = await fixture();
    await leftover(dir, { lock: exited() });
    await leftover(dir, { lock: exited(), content: login('other', 'FOREIGN') });
    await leftover(dir, { lock: exited(), content: 'cut of' });
    await leftover(dir, { lock: { pid: null }, lockAgeMs: 2 * 60 * 60_000 });
    const saved: { refreshToken: string }[] = [];
    await recoverOrphanedGogLogins(dir, new Set(), '42', async value => { saved.push(value); });
    expect(saved.map(value => value.refreshToken)).toEqual(['ROTATED', 'ROTATED']);
    expect(await readdir(dir)).toEqual([]);
  });
  it('leaves folders of saved jobs, folders without a login, other files and a backend that may still run', async () => {
    const dir = await fixture();
    const owned = await leftover(dir, { lock: exited() }), starting = await leftover(dir, { lock: { pid: null } });
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
    try {
      const running = await leftover(dir, { lock: { pid: child.pid } }), plain = randomUUID();
      await mkdir(join(dir, plain, 'heroic_gogdl'), { recursive: true });
      await writeFile(join(dir, 'jobs.json'), '{}');
      const save = vi.fn(async () => {});
      await recoverOrphanedGogLogins(dir, new Set([owned]), '42', save);
      expect(save).not.toHaveBeenCalled();
      expect((await readdir(dir)).sort()).toEqual([owned, starting, running, plain, 'jobs.json'].sort());
      expect(await readdir(join(dir, running))).toContain('auth-Ab1');
    } finally { process.kill(-child.pid!, 'SIGKILL'); }
  });
  it('keeps the file when the login could not be saved', async () => {
    const dir = await fixture(), id = await leftover(dir, { lock: exited() });
    await recoverOrphanedGogLogins(dir, new Set(), '42', async () => { throw new Error('disk full'); });
    expect(await readdir(dir)).toEqual([id]);
  });
});
