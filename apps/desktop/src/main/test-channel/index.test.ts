// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestChannel, monotonicMs } from './index';
import { TEST_CHANNEL_FLAG, testChannelSocketPath, type TestChannelEvent } from '../../shared/test-channel';

let dir: string;
let flagPath: string;
let socketPath: string;
const open: Array<{ close(): Promise<void> }> = [];
const sockets: Socket[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loadkit-tc-'));
  flagPath = join(dir, TEST_CHANNEL_FLAG);
  socketPath = testChannelSocketPath(dir);
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  for (const c of open.splice(0)) await c.close();
  rmSync(dir, { recursive: true, force: true });
});

const BOOT = '6c1f8a3e-0b1d-4c64-8a3f-1d2e3f4a5b6c';
/** The flag file as the runner writes it: this boot's id. */
const setFlag = () => writeFileSync(flagPath, `${BOOT}\n`);

function channel(deps: Partial<Parameters<typeof createTestChannel>[0]> = {}) {
  const c = createTestChannel({ flagPath, socketPath, bootId: () => BOOT, log: () => undefined, now: () => 1234.5, ...deps });
  open.push(c);
  return c;
}

/** Connects and collects every JSON line received; `next(n)` resolves once n lines have arrived. */
async function client() {
  const socket: Socket = await new Promise((resolve, reject) => {
    const s = connect(socketPath, () => resolve(s));
    s.once('error', reject);
  });
  sockets.push(socket);
  const lines: TestChannelEvent[] = [];
  let buf = '';
  const waiters: Array<() => void> = [];
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, at)) as TestChannelEvent);
      buf = buf.slice(at + 1);
    }
    waiters.splice(0).forEach((w) => w());
  });
  return {
    socket,
    lines,
    async next(n: number): Promise<TestChannelEvent[]> {
      while (lines.length < n) await new Promise<void>((r) => { waiters.push(r); });
      return lines.slice(0, n);
    },
  };
}

describe('createTestChannel and the boot id in the flag file', () => {
  it('a flag file from another boot (or empty, or unreadable) is no flag: no socket, no channel, and it says why', async () => {
    for (const content of ['another-boot', '']) {
      const log = vi.fn();
      writeFileSync(flagPath, content);
      const c = channel({ log });
      expect(c.enabled).toBe(false);
      expect(existsSync(socketPath)).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/ignoring.*another boot/));
    }
    expect(channel({ bootId: () => null }).enabled).toBe(false);
  });

  it('with no flag file the only file system access is the one failed read that existsSync was; the boot id is never asked for', () => {
    const readFile = vi.fn((_path: string): string => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
    const bootId = vi.fn(() => BOOT);
    expect(channel({ readFile, bootId }).enabled).toBe(false);
    expect(readFile.mock.calls).toEqual([[flagPath]]);
    expect(bootId).not.toHaveBeenCalled();
  });

  it('a flag file holding this boot\'s id opens the channel', () => {
    setFlag();
    expect(channel().enabled).toBe(true);
  });
});

describe('createTestChannel', () => {
  it('disabled without the flag file: emit is a no-op and no socket file exists', async () => {
    const c = channel();
    expect(c.enabled).toBe(false);
    expect(() => c.emit({ t: 'gate', suspended: true, via: 'focus' })).not.toThrow();
    expect(existsSync(socketPath)).toBe(false);
  });

  it('enabled: a client receives hello, then each emitted event as one JSON line with at stamped', async () => {
    setFlag();
    const c = channel({ version: '9.9.9' });
    expect(c.enabled).toBe(true);
    const cl = await client();
    const [hello] = await cl.next(1);
    expect(hello).toEqual({ t: 'hello', at: 1234.5, pid: process.pid, version: '9.9.9', features: ['launchLock'] });
    c.emit({ t: 'gate', suspended: true, via: 'gamescope' });
    c.emit({ t: 'press', at: 50, path: 'evdev', intent: 'confirm', fate: 'acted' });
    const lines = await cl.next(3);
    expect(lines[1]).toEqual({ t: 'gate', at: 1234.5, suspended: true, via: 'gamescope' });
    expect(lines[2]).toEqual({ t: 'press', at: 50, path: 'evdev', intent: 'confirm', fate: 'acted' });
  });

  it('a late client gets hello, the latest nav and the latest devices first', async () => {
    setFlag();
    const c = channel();
    c.emit({ t: 'nav', route: '/a', focus: null, ring: false });
    c.emit({ t: 'nav', route: '/b', focus: 'tile', ring: true });
    c.emit({ t: 'devices', devices: [] });
    c.emit({ t: 'devices', devices: [{ path: '/dev/input/event3', name: 'pad', vendor: '045e', product: '028e' }] });
    c.emit({ t: 'gate', suspended: false, via: 'focus' });
    const cl = await client();
    const lines = await cl.next(3);
    expect(lines.map((l) => l.t)).toEqual(['hello', 'nav', 'devices']);
    expect(lines[1]).toMatchObject({ route: '/b', focus: 'tile', ring: true });
    expect(lines[2]).toMatchObject({ devices: [{ path: '/dev/input/event3', vendor: '045e' }] });
  });

  it('socket file is created 0600 and a stale one is replaced', async () => {
    setFlag();
    // A stale socket: a server that was never cleaned up, left as a file at the path.
    const stale = createServer();
    await new Promise<void>((r) => stale.listen(socketPath, r));
    stale.unref();
    const c = channel();
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
    const cl = await client();
    expect((await cl.next(1))[0]?.t).toBe('hello');
    expect(c.enabled).toBe(true);
    stale.close();
  });

  it('a client that disconnects mid-stream does not throw from emit', async () => {
    setFlag();
    const log = vi.fn();
    const c = channel({ log });
    const gone = await client();
    const stays = await client();
    await gone.next(1);
    await stays.next(1);
    gone.socket.destroy();
    for (let i = 0; i < 20; i++) expect(() => c.emit({ t: 'gate', suspended: i % 2 === 0, via: 'focus' })).not.toThrow();
    const lines = await stays.next(21);
    expect(lines).toHaveLength(21);
  });

  it('emit after close does nothing', async () => {
    setFlag();
    const c = channel();
    const cl = await client();
    await cl.next(1);
    await c.close();
    expect(() => c.emit({ t: 'gate', suspended: true, via: 'focus' })).not.toThrow();
    await new Promise((r) => setTimeout(r, 30));
    expect(cl.lines).toHaveLength(1);
    expect(existsSync(socketPath)).toBe(false);
  });
});

describe('monotonicMs', () => {
  it('is a non-decreasing millisecond float', () => {
    const a = monotonicMs();
    const b = monotonicMs();
    expect(b).toBeGreaterThanOrEqual(a);
    expect(a).toBeGreaterThan(0);
  });
});
