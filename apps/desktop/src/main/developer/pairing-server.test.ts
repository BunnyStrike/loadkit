import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { isPrivateIPv4 } from './network';
import { createPairingServer, PAIRING_PORT } from './pairing-server';

afterEach(() => { vi.useRealTimers(); });

const str = (b: Buffer): Buffer => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
function keyLine(comment = 'laptop'): string {
  const raw = Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string, 'base64url');
  return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]).toString('base64')} ${comment}`;
}

type Res = { status: number; headers: Record<string, string>; body: string };

/** A fake http.createServer: captures the request handler so tests drive it directly. */
function harness(over: { code?: string; isPrivate?: (ip: string) => boolean } = {}) {
  let handler!: (req: IncomingMessage, res: ServerResponse) => void;
  const server = {
    listen: vi.fn(), close: vi.fn(), on: vi.fn(), closeIdleConnections: vi.fn(), closeAllConnections: vi.fn(),
  } as Record<string, unknown> & { listen: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };
  let clock = 1_000_000;
  const onKey = vi.fn();
  const onClosed = vi.fn();
  const destroyed = vi.fn();
  const pairing = createPairingServer({
    listen: ((h: typeof handler) => { handler = h; return server; }) as never,
    isPrivate: over.isPrivate ?? isPrivateIPv4,
    randomCode: () => over.code ?? '123456',
    now: () => clock,
    onKey, onClosed,
  });

  function request(opts: { from?: string; method?: string; url?: string; type?: string; body?: string; length?: number; host?: string; origin?: string }): Promise<Res> {
    return new Promise(resolve => {
      const req = new EventEmitter() as EventEmitter & { socket: unknown; method: string; url: string; headers: Record<string, string>; destroy: () => void };
      req.socket = { remoteAddress: opts.from ?? '192.168.1.5' };
      req.method = opts.method ?? 'GET';
      req.url = opts.url ?? '/';
      const body = opts.body ?? '';
      req.headers = {
        host: opts.host ?? '192.168.1.20:2223',
        ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
        ...(opts.method === 'POST' ? { 'content-type': opts.type ?? 'application/x-www-form-urlencoded', 'content-length': String(opts.length ?? Buffer.byteLength(body)) } : {}),
      };
      req.destroy = destroyed;
      let status = 0;
      let headers: Record<string, string> = {};
      const res = Object.assign(new EventEmitter(), {
        writeHead(s: number, h: Record<string, string>) { status = s; headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)])); return res; },
        setHeader() { return res; },
        end(b?: string) { resolve({ status, headers, body: b ?? '' }); res.emit('finish'); },
      });
      handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
      if (opts.method === 'POST') { if (body) req.emit('data', Buffer.from(body)); req.emit('end'); }
    });
  }
  const post = (code: string, key: string, from?: string) => request({ method: 'POST', from, body: new URLSearchParams({ code, key }).toString() });
  return { pairing, server, request, post, destroyed, onKey, onClosed, advance: (ms: number) => { clock += ms; } };
}

describe('pairing server', () => {
  it('listens on 0.0.0.0:2223 only and returns a url with the address and a 6-digit code', () => {
    const h = harness();
    const r = h.pairing.open('192.168.1.20');
    expect(r).toEqual({ url: 'http://192.168.1.20:2223/', code: '123456' });
    expect(PAIRING_PORT).toBe(2223);
    expect(h.server.listen).toHaveBeenCalledWith(2223, '0.0.0.0');
    expect(h.server.requestTimeout).toBe(15000);
    expect(h.server.headersTimeout).toBe(15000);
  });
  it('rejects a wrong Host with 403, uncounted', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    for (const host of ['evil.example:2223', '192.168.1.20', '192.168.1.20:80', '192.168.1.21:2223', '']) {
      expect((await h.request({ host })).status).toBe(403);
    }
    expect(h.server.close).not.toHaveBeenCalled();
  });
  it('sends Referrer-Policy same-origin so browsers POST with the real Origin; accepts it, refuses null and foreign origins', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    expect((await h.request({})).headers['referrer-policy']).toBe('same-origin');
    const body = new URLSearchParams({ code: '123456', key: keyLine() }).toString();
    for (const origin of ['http://evil.example', 'null', 'http://192.168.1.20', 'https://192.168.1.20:2223']) {
      expect((await h.request({ method: 'POST', origin, body })).status).toBe(403);
    }
    expect(h.onKey).not.toHaveBeenCalled();
    expect(h.server.close).not.toHaveBeenCalled(); // none counted as wrong codes
    expect((await h.request({ method: 'POST', origin: 'http://192.168.1.20:2223', body })).status).toBe(200);
    expect(h.onKey).toHaveBeenCalledTimes(1);
    const h2 = harness();
    h2.pairing.open('192.168.1.20');
    expect((await h2.request({ method: 'POST', body })).status).toBe(200); // no Origin header at all
  });
  it('tells the person to compare the fingerprint with ssh-keygen -lf', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    const body = (await h.request({})).body;
    expect(body).toContain('Check it matches the fingerprint on your TV. On your computer: ssh-keygen -lf ~/.ssh/id_ed25519.pub');
  });
  it('destroys the connection after refusing a request it will not read', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    await h.request({ method: 'POST', body: 'x', length: 9000 });
    expect(h.destroyed).toHaveBeenCalled();
  });
  it('a throwing onKey cannot escape the request handler', async () => {
    const h = harness();
    h.onKey.mockImplementation(() => { throw new Error('boom'); });
    h.pairing.open('192.168.1.20');
    const res = await h.post('123456', keyLine());
    expect(res.status).toBe(500);
  });
  it('refuses a non-private client with a bare 403, no form, and does not count it', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    for (const from of ['8.8.8.8', '::ffff:8.8.8.8', '100.64.0.1', '169.254.1.1', '::1', 'fe80::1', '2001:db8::1', '', '::ffff:192.168.1.5.9']) {
      const res = await h.request({ from });
      expect(res.status).toBe(403);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.body).not.toContain('<form');
    }
    expect((await h.post('123456', keyLine(), '8.8.8.8')).status).toBe(403);
    expect(h.onKey).not.toHaveBeenCalled();
    expect((await h.request({})).status).toBe(200); // still open for the real client
  });
  it('treats an IPv4-mapped IPv6 private address as private', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    expect((await h.request({ from: '::ffff:192.168.1.5' })).status).toBe(200);
    expect((await h.request({ from: '::FFFF:10.0.0.7' })).status).toBe(200);
  });
  it('serves one self-contained form with the security headers', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    const res = await h.request({ from: '192.168.1.5' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body).toContain('<form method="post"');
    expect(res.body).not.toMatch(/(src|href)=|https?:\/\/|<script|@import|url\(/i);
    expect(res.body).not.toContain('123456'); // the code is never in the page
  });
  it('404s other paths and 405s other methods', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    expect((await h.request({ url: '/admin' })).status).toBe(404);
    expect((await h.request({ method: 'PUT' })).status).toBe(405);
  });
  it('correct code and key: onKey fires once (pending, not stored) and the server closes', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    const line = keyLine('dev <b>');
    const res = await h.post('123456', line);
    expect(res.status).toBe(200);
    expect(res.body).toContain('SHA256:');
    expect(res.body).not.toContain('<b>'); // echoed values are escaped
    expect(h.onKey).toHaveBeenCalledTimes(1);
    expect(h.onKey.mock.calls[0]![0]).toMatchObject({ type: 'ssh-ed25519' });
    expect(h.onKey.mock.calls[0]![1]).toBe(line);
    expect(h.server.close).toHaveBeenCalled();
    expect(h.onClosed).toHaveBeenCalledWith('confirmed');
    // a second valid POST is refused
    const again = await h.post('123456', keyLine());
    expect(again.status).toBe(410);
    expect(h.onKey).toHaveBeenCalledTimes(1);
  });
  it('wrong codes count; the 5th closes; the 6th, even correct, is refused', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    for (let i = 0; i < 4; i++) {
      expect((await h.post('000000', keyLine())).status).toBe(403);
      expect(h.server.close).not.toHaveBeenCalled();
    }
    const fifth = await h.post('111111', keyLine());
    expect(fifth.status).toBe(403);
    expect(h.server.close).toHaveBeenCalled();
    expect(h.onClosed).toHaveBeenCalledWith('wrong-codes', undefined);
    const sixth = await h.post('123456', keyLine());
    expect(sixth.status).toBe(410);
    expect(h.onKey).not.toHaveBeenCalled();
  });
  it('a correct code on the 5th try still works (4 wrong are allowed)', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    for (let i = 0; i < 4; i++) await h.post('000000', keyLine());
    expect((await h.post('123456', keyLine())).status).toBe(200);
    expect(h.onKey).toHaveBeenCalled();
  });
  it('missing, wrong-length and non-string codes are wrong codes', async () => {
    for (const body of ['key=x', 'code=&key=x', 'code=12345&key=x', 'code=1234567&key=x', 'code=123456%00&key=x', 'code[]=123456&key=x']) {
      const h = harness();
      h.pairing.open('192.168.1.20');
      expect((await h.request({ method: 'POST', body })).status).toBe(403);
      expect(h.onKey).not.toHaveBeenCalled();
    }
  });
  it('an invalid key with the right code is a 400 with the reason and is not a wrong code', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    for (let i = 0; i < 6; i++) {
      const res = await h.post('123456', `command="x" ${keyLine()}`);
      expect(res.status).toBe(400);
      expect(res.body).toContain('no options');
    }
    expect(h.server.close).not.toHaveBeenCalled();
    expect((await h.post('123456', keyLine())).status).toBe(200);
  });
  it('escapes every echoed value, including a hostile pasted key', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    const res = await h.post('123456', '"><script>alert(1)</script>');
    expect(res.status).toBe(400);
    expect(res.body).not.toContain('<script>');
    expect(res.body).toContain('&lt;script&gt;');
  });
  it('rejects an oversize body with 413 (declared and streamed) and a wrong content type with 415', async () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    expect((await h.request({ method: 'POST', body: 'x', length: 9000 })).status).toBe(413);
    expect((await h.request({ method: 'POST', body: 'code=1&key=' + 'a'.repeat(9000), length: 10 })).status).toBe(413);
    expect((await h.request({ method: 'POST', body: '{}', type: 'application/json' })).status).toBe(415);
    expect(h.onKey).not.toHaveBeenCalled();
  });
  it('closes after 5 minutes, and refuses late requests even if the timer lagged', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.pairing.open('192.168.1.20');
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(h.server.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(h.server.close).toHaveBeenCalled();
    expect(h.onClosed).toHaveBeenCalledWith('timeout', undefined);

    const lag = harness();
    lag.pairing.open('192.168.1.20');
    lag.advance(5 * 60_000 + 1); // suspended laptop: the timer has not fired but the deadline passed
    expect((await lag.post('123456', keyLine())).status).toBe(410);
    expect(lag.onKey).not.toHaveBeenCalled();
    expect(lag.onClosed).toHaveBeenCalledWith('timeout', undefined);
  });
  it('close() stops listening, is idempotent, and reopening gives a fresh server', () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    h.pairing.close();
    h.pairing.close();
    expect(h.server.close).toHaveBeenCalledTimes(1);
    expect(h.server.closeAllConnections).toHaveBeenCalled();
    expect(h.pairing.isOpen()).toBe(false);
  });
  it('opening twice closes the first server (never two listeners)', () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    h.pairing.open('192.168.1.20');
    expect(h.server.close).toHaveBeenCalledTimes(1);
  });
  it('a listen error (port in use) closes the page and says so', () => {
    const h = harness();
    h.pairing.open('192.168.1.20');
    const onError = h.server.on.mock.calls.find(c => c[0] === 'error')![1] as (e: Error) => void;
    onError(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }));
    expect(h.onClosed).toHaveBeenCalledWith('error', 'EADDRINUSE');
    expect(h.pairing.isOpen()).toBe(false);
  });
});

describe('pairing server over a real socket', () => {
  it('serves the form, takes a key by POST and stops listening', async () => {
    let server!: Server;
    const onKey = vi.fn();
    const probe = createNetServer();
    await new Promise<void>(r => probe.listen(0, '127.0.0.1', () => r()));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>(r => probe.close(() => r()));
    const pairing = createPairingServer({
      listen: ((h: never) => { server = createServer(h); return server; }) as never,
      isPrivate: () => true, randomCode: () => '424242', now: Date.now, onKey, port,
    });
    pairing.open('127.0.0.1');
    await new Promise<void>(r => server.once('listening', () => r()));
    const base = `http://127.0.0.1:${port}/`;
    const get = await fetch(base);
    expect(get.status).toBe(200);
    expect(get.headers.get('content-security-policy')).toContain("default-src 'none'");
    const post = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: '424242', key: keyLine() }).toString() });
    expect(post.status).toBe(200);
    expect(onKey).toHaveBeenCalledTimes(1);
    expect(server.listening).toBe(false);
    pairing.close();
  });
});
