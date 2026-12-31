// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { delimiter, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentServer } from '../src/main/developer/tools/agent-server';
// @ts-expect-error plain .mjs helper without types
import { buildId } from './push-game.mjs';
import { realPushedGames } from '../src/main/developer/tools/pushed-games.test-utils';

const SCRIPT = resolve(__dirname, 'push-game.mjs');
const INBOX = '.config/@novalite/loadkit-desktop/developer/inbox';
const hasRsync = spawnSync('rsync', ['--version']).status === 0;
const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });

/** A "device" that is a folder on this computer: `ssh` is replaced by a script that runs the command there. */
function device(o: { inbox?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lk-push-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const runtime = join(root, 'run');
  for (const d of [home, bin, runtime]) mkdirSync(d);
  if (o.inbox !== false) mkdirSync(join(home, INBOX), { recursive: true });
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh
while :; do case "$1" in -o|-p|-l) shift 2;; -*) shift;; *) break;; esac; done
[ "$1" = down ] && { echo "no route" >&2; exit 255; }
shift
cd '${home}' && XDG_RUNTIME_DIR='${runtime}' exec sh -c "$*"
`, { mode: 0o755 });
  const game = join(root, 'export');
  mkdirSync(game);
  writeFileSync(join(game, 'Game.x86_64'), '#!/bin/sh\necho "started $1"\n', { mode: 0o755 });
  writeFileSync(join(game, 'Game.pck'), 'data');
  // Not spawnSync: the agent it talks to runs in this process.
  const push = (...args: string[]) => new Promise<{ code: number; out: Record<string, unknown> }>((done) => {
    execFile(process.execPath, [SCRIPT, ...args], { env: { ...process.env, PATH: `${bin}${delimiter}${process.env['PATH']}` } }, (e, stdout) => done({ code: e ? 1 : 0, out: JSON.parse(stdout) }));
  });
  const send = (...more: string[]) => push('push', '--to', 'deck@box', '--game', 'my-game', '--dir', game, '--exec', 'Game.x86_64', ...more);
  return { game, runtime, push, send, games: join(home, INBOX, 'games') };
}

async function withAgent(d: ReturnType<typeof device>) {
  const games = realPushedGames(d.games);
  const agent = createAgentServer({
    runtimeDir: d.runtime, uid: process.getuid!(), pid: process.pid, alive: () => false,
    fs: { ...fs, readdirSync: (p: string) => fs.readdirSync(p), readlinkSync: (p: string) => fs.readlinkSync(p, 'utf8') }, join, createServer,
    randomToken: () => 'secret-token', ui: {} as never, logs: () => [], now: () => 1, onChanged: () => {}, log: () => {},
    games: {
      list: () => { games.scan(); return { ok: true, games: games.list() }; },
      play: (id, track, build) => games.play(id, track, build), stop: id => games.stop(id), log: id => games.runLog(id),
    },
  });
  await agent.start();
  expect(agent.state().error).toBeUndefined();
  cleanup.push(() => agent.stop());
}

describe('push-game arguments', () => {
  it('never lets anything but plain names reach the remote shell', async () => {
    const d = device();
    for (const args of [
      ['list', '--to', '-oProxyCommand=x'], ['list', '--to', 'a b'], ['list', '--to', 'deck@box;id'],
      ['play', '--to', 'box', '--game', "x'; rm -rf ~"], ['play', '--to', 'box', '--game', 'x', '--track', '../y'],
      ['list', '--to', 'box', '--inbox', "a'b"], ['list', '--to', 'box', '--port', '22 -oX'], ['format', '--to', 'box'], ['list', '--nope'],
    ]) expect(await d.push(...args)).toMatchObject({ code: 1, out: { ok: false } });
  });
});

describe('push-game build ids and checks', () => {
  it('names a build later than the newest on the device, even with a slow clock', () => {
    const now = new Date('2026-12-30T10:00:00Z');
    expect(buildId(now, 'abc1234', undefined)).toBe('20261230-100000-abc1234');
    expect(buildId(now, undefined, '20261230-095959-fff')).toBe('20261230-100000');
    expect(buildId(now, 'abc', '20261230-100000-fff')).toBe('20261230-100001-abc');
    expect(buildId(now, 'abc', '20261231-235959')).toBe('20270101-000000-abc');
  });

  it('refuses a build the device could not play before sending anything', async () => {
    const d = device();
    writeFileSync(join(d.game, 'Game.exe'), 'MZ..');
    expect((await d.send('--exec', 'Game.exe')).out['error']).toContain('Windows build');
    expect((await d.send('--exec', 'Game.pck')).out['error']).toContain("isn't a Linux program");
    writeFileSync(join(d.game, '..', 'outside.sh'), '#!/bin/sh\n');
    symlinkSync('../outside.sh', join(d.game, 'linked.sh'));
    expect((await d.send('--exec', 'linked.sh')).out['error']).toContain('links to a file outside');
    expect((await d.send('--name', 'x'.repeat(81))).out['error']).toContain('80 characters');
    expect(existsSync(d.games)).toBe(false);
  });

  it('runs the same through a linked path', () => {
    const root = mkdtempSync(join(tmpdir(), 'lk-link-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    symlinkSync(SCRIPT, join(root, 'push-game.mjs'));
    const r = spawnSync(process.execPath, [join(root, 'push-game.mjs'), 'list', '--to', 'bad host'], { encoding: 'utf8' });
    expect([r.status, JSON.parse(r.stdout).ok]).toEqual([1, false]);
  });
});

describe.skipIf(!hasRsync)('push-game against a stand-in device', () => {
  it('uploads a whole build that Loadkit can play, then only changes', async () => {
    const d = device();
    const first = await d.send('--name', "James's Game", '--arg=--demo', '--notes', 'first $(id)');
    expect(first).toMatchObject({ code: 0, out: { ok: true, game: 'my-game', track: 'dev' } });
    const games = realPushedGames(d.games);
    games.scan();
    expect(games.installed()).toMatchObject([{ name: "James's Game (dev)" }]);
    expect(games.list()[0]!.tracks[0]!.builds[0]!.notes).toBe('first $(id)');
    // The next build starts as a copy of the last one; files the new export dropped go away, and the old build is untouched.
    rmSync(join(d.game, 'Game.pck'));
    writeFileSync(join(d.game, 'New.pck'), 'new');
    await new Promise(r => setTimeout(r, 1100));
    const second = await d.send();
    const at = (b: unknown) => readdirSync(join(d.games, 'my-game', 'dev', String(b), 'files')).sort();
    expect(at(second.out['build'])).toEqual(['Game.x86_64', 'New.pck']);
    expect(at(first.out['build'])).toEqual(['Game.pck', 'Game.x86_64']);
    expect(readdirSync(join(d.games, 'my-game', 'dev'))).toHaveLength(2);
  });

  it('push, play, read the log, list and stop, with only the push-game command', async () => {
    const d = device();
    await withAgent(d);
    expect(await d.send('--track', 'beta', '--arg=now', '--play')).toMatchObject({ code: 0, out: { ok: true, track: 'beta', playing: true } });
    let log = await d.push('log', '--to', 'box', '--game', 'my-game');
    for (let i = 0; i < 20 && log.out['text'] === ''; i++) log = await d.push('log', '--to', 'box', '--game', 'my-game');
    expect(log.out['text']).toBe('started now\n');
    expect((await d.push('list', '--to', 'box')).out).toMatchObject({ ok: true, games: [{ id: 'my-game', track: 'beta' }] });
    expect(JSON.stringify((await d.push('list', '--to', 'box')).out)).not.toContain('secret-token');
    expect(await d.push('stop', '--to', 'box', '--game', 'my-game')).toMatchObject({ code: 1, out: { error: "That game isn't running." } });
  });

  it('--play starts the build just pushed even when the device has one from a faster clock', async () => {
    const d = device();
    await withAgent(d);
    const ahead = new Date(Date.now() + 3_600_000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    fs.cpSync(d.game, join(d.games, 'my-game', 'dev', ahead, 'files'), { recursive: true });
    writeFileSync(join(d.games, 'my-game', 'dev', ahead, 'loadkit-game.json'), JSON.stringify({ format: 1, name: 'G', exec: 'Game.x86_64' }));
    const r = await d.send('--play');
    expect(r).toMatchObject({ code: 0, out: { playing: true } });
    expect((await d.push('log', '--to', 'box', '--game', 'my-game')).out['build']).toBe(r.out['build']);
    // Another track counts too: the library shows the track pushed to last.
    await d.send('--track', 'beta');
    expect((await d.push('list', '--to', 'box')).out).toMatchObject({ games: [{ track: 'beta' }] });
  });

  it('says what to turn on, and leaves nothing behind when it fails', async () => {
    const off = device({ inbox: false });
    expect((await off.send()).out['error']).toContain('Turn on Push builds');
    const d = device();
    expect((await d.push('list', '--to', 'box')).out['error']).toContain('Turn on Agent control');
    expect((await d.push('list', '--to', 'down')).out['error']).toContain("Couldn't connect");
    expect((await d.send('--exec', 'Missing')).out['error']).toContain("isn't a file in");
    expect(existsSync(d.games)).toBe(false);
    // The build is there even when it can't be started, and the message says so.
    const r = await d.send('--play');
    expect(r).toMatchObject({ code: 1 });
    expect(r.out['error']).toContain("but couldn't start it");
    expect(readFileSync(join(d.games, 'my-game', 'dev', readdirSync(join(d.games, 'my-game', 'dev'))[0]!, 'loadkit-game.json'), 'utf8')).toContain('Game.x86_64');
  });
});
