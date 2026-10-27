// Opens one evdev device node for GamepadReader (see DeviceHandle in reader.ts).
//
// WHY NOT A READ STREAM. fs.createReadStream reads through Node's shared worker pool (UV_THREADPOOL_SIZE, 4 by default),
// and a read on a device node only returns when the device sends input. Each quiet controller therefore holds one of
// the pool's threads indefinitely. A controller such as an 8BitDo shows up as three nodes; with Steam's virtual pad
// that is four, every thread is held, and everything else that queues on the pool (DNS lookups for every request, file
// reads, crypto) waits until someone presses a button: the catalogs and the games list never load (2026-10-25, Steam
// Machine). So the node is opened non-blocking and drained with readSync on the main thread instead, from the reader's
// own tick (drainDevices, called by index.ts just before GamepadReader.poll). A read with nothing waiting returns EAGAIN
// at once; nothing ever waits on a device.
import { closeSync, constants, openSync, readSync } from 'node:fs';
import type { DeviceHandle } from './reader';
import { INPUT_EVENT_SIZE } from './struct';

/** Room for 1024 input_event structs: a whole burst in one read. evdev only ever hands back whole events. */
const READ_CHUNK_SIZE = INPUT_EVENT_SIZE * 1024;
/** A cap on reads per tick, so a device flooding events can never hold the main thread. */
const MAX_READS_PER_TICK = 16;

/** The system calls a device needs, injectable for tests. */
export interface DeviceIo {
  open(path: string, flags: number): number;
  /** Bytes read; 0 at end of file. Throws (EAGAIN when nothing is waiting). */
  read(fd: number, buffer: Buffer): number;
  close(fd: number): void;
  /** Calls fn on every drain; returns the function that stops it. */
  onDrain(fn: () => void): () => void;
}

const drains = new Set<() => void>();

/** Reads whatever every open device has waiting. Called once per GamepadReader tick, right before poll(), so events
 *  read here turn into intents in the same tick. */
export function drainDevices(): void {
  for (const drain of [...drains]) drain();
}

const realIo: DeviceIo = {
  open: (path, flags) => openSync(path, flags),
  read: (fd, buffer) => readSync(fd, buffer, 0, buffer.length, null),
  close: (fd) => closeSync(fd),
  onDrain: (fn) => {
    drains.add(fn);
    return () => drains.delete(fn);
  },
};

export function openDeviceNode(devicePath: string, io: DeviceIo = realIo): DeviceHandle | null {
  let fd: number;
  try {
    fd = io.open(devicePath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  const buffer = Buffer.alloc(READ_CHUNK_SIZE);
  let dataCb: ((chunk: Buffer) => void) | undefined;
  let errorCb: ((err: Error) => void) | undefined;
  let endCb: (() => void) | undefined;
  let closeCb: (() => void) | undefined;
  let open = true;

  /** Stops reading and closes the node; true only for the call that actually did it. */
  const release = (): boolean => {
    if (!open) return false;
    open = false;
    stop();
    try {
      io.close(fd);
    } catch {
      // Already gone with the device; nothing left to release.
    }
    return true;
  };

  const drain = () => {
    for (let reads = 0; open && reads < MAX_READS_PER_TICK; reads++) {
      let count: number;
      try {
        count = io.read(fd, buffer);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') return;
        // Unplugged (ENODEV) or broken: a stream would have errored here too. GamepadReader drops the device and the next
        // rescan reopens it if it comes back.
        if (release()) errorCb?.(err as Error);
        return;
      }
      if (count === 0) {
        // See DeviceHandle.onEnd: an evdev node only reaches end of file when the device has gone.
        if (release()) endCb?.();
        return;
      }
      // A copy: the buffer is reused on the next read, and the parser may hold on to a partial event.
      dataCb?.(Buffer.from(buffer.subarray(0, count)));
    }
  };
  const stop = io.onDrain(drain);

  return {
    onData: (cb) => {
      dataCb = cb;
    },
    onError: (cb) => {
      errorCb = cb;
    },
    onEnd: (cb) => {
      endCb = cb;
    },
    onClose: (cb) => {
      closeCb = cb;
    },
    close: () => {
      // A stream reported 'close' after its own close() too, a tick later; GamepadReader ignores the one it caused.
      if (release()) setImmediate(() => closeCb?.());
    },
  };
}
