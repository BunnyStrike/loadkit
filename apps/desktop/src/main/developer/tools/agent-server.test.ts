import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, statSync, readFileSync, existsSync } from 'node:fs';
import { createServer, request, Agent } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentServer, tokenMatches, TEST_ID_RE, type AgentUi } from './agent-server';

type Res = { status: number; body: string; type?: string };
function call(socketPath: string, method: string, path: string, token?: string, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = request({ socketPath, method, path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), type: res.headers['content-type'] }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const dirs: string[] = [];
const servers: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mk(over: Partial<Parameters<typeof createAgentServer>[0]> = {}) {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'lk-agent-'));
  dirs.push(runtimeDir);
  const ui: AgentUi = {
    state: vi.fn(async () => ({ route: 'library', focused: { testId: 'tile-1', text: 'Tile' }, title: 'Loadkit', text: 'hello' })),
    input: vi.fn(async () => 'ok' as const),
    navigate: vi.fn(() => true),
    press: vi.fn(async (id: string) => (id === 'present' ? 'ok' as const : id === 'busy' ? 'held' as const : 'missing' as const)),
    screenshot: vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  };
  const games = {
    list: vi.fn(() => ({ ok: true as const, games: [] })), play: vi.fn(async () => ({ ok: true as const, track: 'dev' })),
    stop: vi.fn(async () => ({ ok: false as const, error: "That game isn't running." })), log: vi.fn(() => ({ ok: true as const, text: 'hi' })),
  };
  let n = 0;
  const onChanged = vi.fn();
  let now = 1_000_000;
  const srv = createAgentServer({
    runtimeDir, uid: process.getuid!(), pid: 4242, alive: () => false,
    fs: { ...fs, readdirSync: (p: string) => fs.readdirSync(p), readlinkSync: (p: string) => fs.readlinkSync(p, 'utf8') }, join, createServer,
    randomToken: () => `tok-${++n}`, ui, games, logs: () => ['a', 'b'], now: () => now, onChanged, log: () => {},
    ...over,
  });
  servers.push(srv);
  return { srv, ui, games, runtimeDir, onChanged, sock: join(runtimeDir, 'loadkit', 'agent.sock'), tokenFile: join(runtimeDir, 'loadkit', 'agent.token'), tick: (ms: number) => { now += ms; } };
}

describe.skipIf(process.platform === 'win32')('agent server', () => {
  it('listens on a 0600 socket in a 0700 folder, with a 0600 token file', async () => {
    const { srv, sock, tokenFile, runtimeDir } = mk();
    await srv.start();
    const st = srv.state();
    expect(st.listening).toBe(true);
    expect(st.socketPath).toBe(sock);
    expect(statSync(join(runtimeDir, 'loadkit')).mode & 0o777).toBe(0o700);
    expect(fs.readlinkSync(sock)).toBe('agent-4242.sock');
    expect(statSync(sock).mode & 0o777).toBe(0o600);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(tokenFile, 'utf8')).toBe('tok-1\n');
  });

  it('refuses every request without the right token', async () => {
    const { srv, sock, ui } = mk();
    await srv.start();
    expect((await call(sock, 'GET', '/v1/state')).status).toBe(401);
    expect((await call(sock, 'GET', '/v1/state', 'wrong')).status).toBe(401);
    expect((await call(sock, 'POST', '/v1/press', 'tok-2', { testId: 'present' })).status).toBe(401);
    expect(ui.press).not.toHaveBeenCalled();
    expect(srv.state().lastUsedAt).toBeUndefined();
  });

  it('serves state, logs and a PNG screenshot with the token', async () => {
    const { srv, sock } = mk();
    await srv.start();
    const s = await call(sock, 'GET', '/v1/state', 'tok-1');
    expect(s.status).toBe(200);
    expect(JSON.parse(s.body).route).toBe('library');
    expect(JSON.parse((await call(sock, 'GET', '/v1/logs', 'tok-1')).body)).toEqual({ lines: ['a', 'b'] });
    const shot = await call(sock, 'GET', '/v1/screenshot', 'tok-1');
    expect(shot.status).toBe(200);
    expect(shot.type).toBe('image/png');
  });

  it('lists, plays, stops and reads pushed games, and passes on a refusal', async () => {
    const { srv, sock, games } = mk();
    await srv.start();
    expect((await call(sock, 'POST', '/v1/games/play', 'wrong', { game: 'g' })).status).toBe(401);
    expect(games.play).not.toHaveBeenCalled();
    expect(JSON.parse((await call(sock, 'GET', '/v1/games', 'tok-1')).body)).toEqual({ ok: true, games: [] });
    expect((await call(sock, 'POST', '/v1/games/play', 'tok-1', { game: 'g', track: 'beta' })).status).toBe(200);
    expect(games.play).toHaveBeenCalledWith('g', 'beta', undefined);
    await call(sock, 'POST', '/v1/games/play', 'tok-1', { game: 'g', track: 'beta', build: 'b1' });
    expect(games.play).toHaveBeenLastCalledWith('g', 'beta', 'b1');
    const stop = await call(sock, 'POST', '/v1/games/stop', 'tok-1', { game: 'g' });
    expect([stop.status, JSON.parse(stop.body).error]).toEqual([409, "That game isn't running."]);
    await call(sock, 'GET', '/v1/games/log?game=g', 'tok-1');
    expect(games.log).toHaveBeenCalledWith('g');
  });

  it('accepts only known intents, routes and well-formed test ids', async () => {
    const { srv, sock, ui } = mk();
    await srv.start();
    expect((await call(sock, 'POST', '/v1/input', 'tok-1', { intent: 'confirm' })).status).toBe(200);
    expect(ui.input).toHaveBeenCalledWith('confirm');
    expect((await call(sock, 'POST', '/v1/input', 'tok-1', { intent: 'reboot' })).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/navigate', 'tok-1', { route: 'settings' })).status).toBe(200);
    expect((await call(sock, 'POST', '/v1/navigate', 'tok-1', { route: 'javascript:alert(1)' })).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'present' })).status).toBe(200);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'absent' })).status).toBe(404);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: '"]); alert(1); //' })).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', 'not json')).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'x'.repeat(5000) })).status).toBe(413);
    expect((await call(sock, 'DELETE', '/v1/state', 'tok-1')).status).toBe(404);
    expect(ui.navigate).toHaveBeenCalledTimes(1);
    expect(ui.press).toHaveBeenCalledTimes(2);
  });

  it('refuses developer controls and answers 409 while a game has the controller', async () => {
    const { srv, sock, ui } = mk();
    await srv.start();
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'developer-tool-agent' })).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'settings-nav-developer' })).status).toBe(400);
    expect((await call(sock, 'POST', '/v1/press', 'tok-1', { testId: 'busy' })).status).toBe(409);
    (ui.input as ReturnType<typeof vi.fn>).mockResolvedValueOnce('held');
    expect((await call(sock, 'POST', '/v1/input', 'tok-1', { intent: 'confirm' })).status).toBe(409);
  });

  it('stop cuts off a kept-alive client at once and still finishes', async () => {
    const { srv, sock } = mk();
    await srv.start();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const keep = (path: string): Promise<number> => new Promise((resolve, reject) => {
      const req = request({ socketPath: sock, path, agent, headers: { authorization: 'Bearer tok-1' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
      req.on('error', reject);
      req.end();
    });
    expect(await keep('/v1/logs')).toBe(200);
    const t = Date.now();
    await srv.stop();
    expect(Date.now() - t).toBeLessThan(1500);
    await expect(keep('/v1/logs')).rejects.toBeTruthy();
    agent.destroy();
  });

  it('stop during start leaves no socket behind', async () => {
    const { srv, sock } = mk();
    const starting = srv.start();
    await srv.stop();
    await starting;
    expect(srv.state().listening).toBe(false);
    expect(existsSync(sock)).toBe(false);
  });

  it('stop leaves another running instance\'s socket and token alone', async () => {
    const a = mk();
    await a.srv.start();
    // A pushed build started in its place, in the same runtime folder.
    const b = createAgentServer({
      runtimeDir: a.runtimeDir, uid: process.getuid!(), pid: 5151, alive: (p) => p === 4242,
      fs: { ...fs, readdirSync: (p: string) => fs.readdirSync(p), readlinkSync: (p: string) => fs.readlinkSync(p, 'utf8') }, join, createServer,
      randomToken: () => 'theirs', ui: { state: async () => null, input: async () => 'ok', navigate: () => true, press: async () => 'ok', screenshot: async () => null },
      games: a.games, logs: () => [], now: () => 1, onChanged: () => {}, log: () => {},
    });
    servers.push(b);
    await b.start();
    expect(existsSync(join(a.runtimeDir, 'loadkit', 'agent-4242.sock'))).toBe(true);
    await a.srv.stop();
    expect(fs.readlinkSync(a.sock)).toBe('agent-5151.sock');
    expect(readFileSync(a.tokenFile, 'utf8')).toBe('theirs\n');
    expect((await call(a.sock, 'GET', '/v1/logs', 'theirs')).status).toBe(200);
  });

  it('clears sockets left by a Loadkit that is no longer running', async () => {
    const a = mk();
    const d = join(a.runtimeDir, 'loadkit');
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const dead = createServer(() => {});
    await new Promise<void>(r => dead.listen(join(d, 'agent-999.sock'), () => r()));
    // Keep the file after close by moving it aside and back (as a crash would leave it).
    fs.renameSync(join(d, 'agent-999.sock'), join(d, 'keep.sock'));
    await new Promise<void>(r => dead.close(() => r()));
    fs.renameSync(join(d, 'keep.sock'), join(d, 'agent-999.sock'));
    await a.srv.start();
    expect(existsSync(join(d, 'agent-999.sock'))).toBe(false);
  });

  it('rotating changes the token; stopping removes the socket and the token file', async () => {
    const { srv, sock, tokenFile } = mk();
    await srv.start();
    expect(await srv.rotate()).toBe(true);
    expect((await call(sock, 'GET', '/v1/logs', 'tok-1')).status).toBe(401);
    expect((await call(sock, 'GET', '/v1/logs', 'tok-2')).status).toBe(200);
    await srv.stop();
    expect(srv.state().listening).toBe(false);
    expect(existsSync(sock)).toBe(false);
    expect(existsSync(tokenFile)).toBe(false);
    expect(await srv.rotate()).toBe(false);
  });

  it('announces last use at most every 30 seconds', async () => {
    const { srv, sock, onChanged, tick } = mk();
    await srv.start();
    onChanged.mockClear();
    await call(sock, 'GET', '/v1/logs', 'tok-1');
    await call(sock, 'GET', '/v1/logs', 'tok-1');
    expect(onChanged).toHaveBeenCalledTimes(1);
    tick(31_000);
    await call(sock, 'GET', '/v1/logs', 'tok-1');
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('does not start without a runtime folder', async () => {
    const { srv } = mk({ runtimeDir: undefined });
    await srv.start();
    expect(srv.state().listening).toBe(false);
    expect(srv.state().error).toMatch(/runtime folder/);
  });

  it('refuses a folder owned by someone else or a symlink', async () => {
    const { srv } = mk({ uid: process.getuid!() + 1 });
    await srv.start();
    expect(srv.state()).toEqual({ listening: false, error: "The agent folder isn't safe to use." });
  });
});

describe('tokenMatches', () => {
  it('is false for missing or different tokens', () => {
    expect(tokenMatches(undefined, 'a')).toBe(false);
    expect(tokenMatches('a', '')).toBe(false);
    expect(tokenMatches('ab', 'a')).toBe(false);
    expect(tokenMatches('abc', 'abc')).toBe(true);
  });
  it('TEST_ID_RE allows plain ids only', () => {
    expect(TEST_ID_RE.test('developer-tool-logs')).toBe(true);
    expect(TEST_ID_RE.test('a"b')).toBe(false);
    expect(TEST_ID_RE.test('')).toBe(false);
  });
});
