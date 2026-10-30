// The Loadkit side of the on-device controller test suite (see shared/test-channel.ts). Opens a
// Unix socket and broadcasts what Loadkit does with each press, one JSON line per event. Exists only
// while `<userData>/test-channel` does: without that file `emit` is a no-op and no socket is opened,
// so a normal install pays nothing and listens on nothing.
import { chmodSync, unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { TEST_CHANNEL_FEATURES, type TestChannelEmit, type TestChannelEvent } from '../../shared/test-channel';
import { flagState } from './boot-id';

/** CLOCK_MONOTONIC in milliseconds, microsecond resolution. */
export function monotonicMs(): number {
  return Number(process.hrtime.bigint() / 1000n) / 1000;
}

export interface TestChannelDeps {
  /** `<userData>/test-channel`: honoured only while it holds this boot's id. */
  flagPath: string;
  /** For tests: the flag file's text, and this boot's id. */
  readFile?: (path: string) => string;
  bootId?: () => string | null;
  socketPath: string;
  /** Sent in `hello`. */
  version?: string;
  now?: () => number;
  log: (msg: string) => void;
}

export interface TestChannel {
  enabled: boolean;
  emit: TestChannelEmit;
  close(): Promise<void>;
}

function disabled(): TestChannel {
  return { enabled: false, emit: () => undefined, close: () => Promise.resolve() };
}

export function createTestChannel(deps: TestChannelDeps): TestChannel {
  const state = flagState(deps.flagPath, { readFile: deps.readFile, bootId: deps.bootId });
  if (state === 'absent') return disabled();
  if (state === 'stale') {
    // Left by a run that never cleaned up (a power loss, a crash): the id in it is from another boot, so it is not this run's.
    deps.log('test channel: ignoring a flag file from another boot (or without this boot\'s id)');
    return disabled();
  }
  const now = deps.now ?? monotonicMs;
  const clients = new Set<Socket>();
  // What a late client needs to know where Loadkit is now; everything else is a moment, not a state.
  let latestNav: TestChannelEvent | null = null;
  let latestDevices: TestChannelEvent | null = null;
  let closed = false;

  const write = (client: Socket, e: TestChannelEvent): void => {
    try {
      client.write(`${JSON.stringify(e)}\n`);
    } catch (err) {
      drop(client, err);
    }
  };
  const drop = (client: Socket, err?: unknown): void => {
    if (!clients.delete(client)) return;
    if (err !== undefined) deps.log(`test channel: client dropped: ${String(err)}`);
    client.destroy();
  };

  // A socket file left by a previous run (or a crash) would make listen() fail with EADDRINUSE.
  try { unlinkSync(deps.socketPath); } catch { /* none there */ }

  const server: Server = createServer((client) => {
    clients.add(client);
    client.on('error', (err) => drop(client, err));
    client.on('close', () => drop(client));
    write(client, { t: 'hello', at: now(), pid: process.pid, version: deps.version ?? 'unknown', features: [...TEST_CHANNEL_FEATURES] });
    if (latestNav) write(client, latestNav);
    if (latestDevices) write(client, latestDevices);
  });
  server.on('error', (err) => deps.log(`test channel: server error: ${String(err)}`));
  // Binding a pipe path is synchronous, so a tight umask here means the socket never exists with a wider
  // mode, not even for a moment; the chmod is the belt to that brace.
  const umask = process.umask(0o177);
  try {
    server.listen(deps.socketPath, () => {
      try { chmodSync(deps.socketPath, 0o600); } catch (err) { deps.log(`test channel: chmod failed: ${String(err)}`); }
    });
  } finally {
    process.umask(umask);
  }

  return {
    enabled: true,
    emit: (e) => {
      if (closed) return;
      const event = { ...e, at: e.at ?? now() } as TestChannelEvent;
      if (event.t === 'nav') latestNav = event;
      else if (event.t === 'devices') latestDevices = event;
      for (const client of clients) write(client, event);
    },
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      for (const client of clients) client.destroy();
      clients.clear();
      return new Promise((resolve) => {
        server.close(() => {
          try { unlinkSync(deps.socketPath); } catch { /* already gone */ }
          resolve();
        });
      });
    },
  };
}
