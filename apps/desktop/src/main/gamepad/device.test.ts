// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { closeSync, constants, mkdtempSync, openSync, promises as fsp, rmSync, writeSync } from 'node:fs';
import { pbkdf2 } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drainDevices, openDeviceNode, type DeviceIo } from './device';
import type { DeviceHandle } from './reader';

/** Resolves with fn's result, or rejects once `ms` passes: a stalled worker pool shows up as a timeout, not a hung suite. */
function within<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return Promise.race([fn(), new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms}ms`)), ms))]);
}

const errno = (code: string) => Object.assign(new Error(code), { code });

// Six held devices only prove anything while the pool has fewer threads than that; a larger UV_THREADPOOL_SIZE would let the
// old blocking reader pass too.
const poolSize = Number(process.env.UV_THREADPOOL_SIZE || 4);

describe.skipIf(process.platform === 'win32')('openDeviceNode with real device-like files', () => {
  let dir: string | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  const writers: number[] = [];
  const handles: DeviceHandle[] = [];
  afterEach(() => {
    clearInterval(ticker);
    // Writers first: a reader blocked on one of these FIFOs only returns once no writer is left.
    for (const fd of writers.splice(0)) closeSync(fd);
    for (const handle of handles.splice(0)) handle.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('keeps Node’s shared worker pool free while more devices are open than it has threads, and still delivers events', async () => {
    // A FIFO with a writer and nothing written behaves like a quiet controller: a blocking read waits for input.
    // Six of them is more than the pool's default four threads (UV_THREADPOOL_SIZE).
    expect(poolSize, 'UV_THREADPOOL_SIZE must stay below the six devices held here').toBeLessThan(6);
    ticker = setInterval(drainDevices, 16); // the reader's tick (index.ts)
    dir = mkdtempSync(join(tmpdir(), 'loadkit-evdev-'));
    const chunks: Buffer[][] = [];
    for (let i = 0; i < 6; i++) {
      const path = join(dir, `event${i}`);
      execFileSync('mkfifo', [path]);
      writers.push(openSync(path, constants.O_RDWR));
      const handle = openDeviceNode(path);
      expect(handle).not.toBeNull();
      handles.push(handle!);
      const got: Buffer[] = [];
      chunks.push(got);
      handle!.onData((chunk) => got.push(Buffer.from(chunk)));
    }

    // Let the devices settle into waiting, as they do for minutes in the running app: work queued straight after opening
    // could otherwise slip into the pool ahead of the first reads.
    await new Promise((r) => setTimeout(r, 250));
    // fs, DNS lookups and crypto all queue on the pool; with it held by device reads none of them would finish.
    await within(2000, () => fsp.stat(dir!));
    await within(2000, () => new Promise<Buffer>((resolve, reject) => pbkdf2('a', 'b', 1, 8, 'sha256', (e, key) => (e ? reject(e) : resolve(key)))));

    const event = Buffer.alloc(24, 7);
    writeSync(writers[3], event);
    await within(1000, async () => {
      while (chunks[3].length === 0) await new Promise((r) => setTimeout(r, 5));
    });
    expect(Buffer.concat(chunks[3])).toEqual(event);
    expect(chunks.filter((got, i) => i !== 3 && got.length > 0)).toEqual([]);
  });
});

describe('openDeviceNode read loop', () => {
  function fakeIo(reads: Array<number | Error | Buffer>) {
    let tick: (() => void) | undefined;
    const stop = vi.fn();
    const io: DeviceIo & { tick(): void } = {
      open: vi.fn(() => 42),
      read: vi.fn((_fd: number, buffer: Buffer) => {
        const next = reads.shift() ?? errno('EAGAIN');
        if (next instanceof Error) throw next;
        if (Buffer.isBuffer(next)) { next.copy(buffer); return next.length; }
        return next;
      }),
      close: vi.fn(),
      onDrain: vi.fn((fn: () => void) => { tick = fn; return stop; }),
      tick: () => tick?.(),
    };
    return { io, stop };
  }

  it('opens the node read-only and non-blocking', () => {
    const { io } = fakeIo([]);
    openDeviceNode('/dev/input/event9', io);
    expect(io.open).toHaveBeenCalledWith('/dev/input/event9', constants.O_RDONLY | constants.O_NONBLOCK);
  });

  it('returns null when the node cannot be opened', () => {
    const { io } = fakeIo([]);
    io.open = vi.fn(() => { throw errno('EACCES'); });
    expect(openDeviceNode('/dev/input/event9', io)).toBeNull();
  });

  it('hands over everything that is waiting each tick, stopping at EAGAIN, and retries after EINTR', () => {
    const a = Buffer.alloc(24, 1), b = Buffer.alloc(48, 2), c = Buffer.alloc(24, 3);
    const { io } = fakeIo([a, b, errno('EAGAIN'), errno('EINTR'), c]);
    const got: Buffer[] = [];
    openDeviceNode('/dev/input/event9', io)!.onData((chunk) => got.push(Buffer.from(chunk)));
    io.tick();
    expect(got).toEqual([a, b]);
    io.tick();
    expect(got).toEqual([a, b]);
    io.tick();
    expect(got).toEqual([a, b, c]);
  });

  it('reports a vanished device once as an error and lets go of it', () => {
    const { io, stop } = fakeIo([errno('ENODEV')]);
    const handle = openDeviceNode('/dev/input/event9', io)!;
    const onError = vi.fn();
    handle.onError(onError);
    io.tick();
    io.tick();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as NodeJS.ErrnoException).code).toBe('ENODEV');
    expect(stop).toHaveBeenCalled();
    expect(io.close).toHaveBeenCalledTimes(1);
    handle.close();
    expect(io.close).toHaveBeenCalledTimes(1);
  });

  it('reports end of file as an end and lets go of the node', () => {
    const { io, stop } = fakeIo([0]);
    const handle = openDeviceNode('/dev/input/event9', io)!;
    const onEnd = vi.fn();
    handle.onEnd(onEnd);
    io.tick();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
    expect(io.close).toHaveBeenCalledWith(42);
  });

  it('close() stops reading, closes the node once and reports close', async () => {
    const { io, stop } = fakeIo([Buffer.alloc(24, 1)]);
    const handle = openDeviceNode('/dev/input/event9', io)!;
    const onData = vi.fn(), onClose = vi.fn();
    handle.onData(onData);
    handle.onClose(onClose);
    handle.close();
    handle.close();
    io.tick();
    expect(onData).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    expect(io.close).toHaveBeenCalledTimes(1);
    await new Promise((r) => setImmediate(r));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
