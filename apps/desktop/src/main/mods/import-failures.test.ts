// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageModArchive } from './import';
import { THEY_HUNGER } from './__fixtures__/they-hunger';

interface SyntheticWorker {
  emit(event: string, message: unknown): boolean;
  terminate: ReturnType<typeof vi.fn>;
}
const control = vi.hoisted(() => ({
  onRead: undefined as (() => void) | undefined,
  onWrite: undefined as (() => Promise<void>) | undefined,
  started: undefined as ((worker: SyntheticWorker) => void) | undefined,
}));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const bytes = await fs.readFile(...args);
      if (String(args[0]).endsWith('/source.7z')) control.onRead?.();
      return bytes;
    },
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).endsWith('/Hunger/a')) await control.onWrite?.();
      return fs.writeFile(...args);
    },
  };
});
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    Worker: class extends EventEmitter {
      postMessage = vi.fn();
      terminate = vi.fn(async () => 0);
      constructor() {
        super();
        control.started?.(this);
      }
    },
  };
});
const roots: string[] = [];
afterEach(async () => {
  control.onRead = undefined;
  control.onWrite = undefined;
  control.started = undefined;
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'mod-import-fault-'));
  roots.push(root);
  const source = join(root, 'input.7z'),
    staging = join(root, 'staging');
  const bytes = Buffer.from('synthetic archive for worker fault injection');
  await writeFile(source, bytes);
  const release = {
    ...THEY_HUNGER,
    archive: {
      ...THEY_HUNGER.archive,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
  let started!: (worker: SyntheticWorker) => void;
  const worker = new Promise<SyntheticWorker>((resolve) => {
    started = resolve;
  });
  control.started = started;
  return { source, staging, release, worker };
}
it('honors cancellation during the final archive read before the worker listener attaches', async () => {
  const f = await fixture(),
    controller = new AbortController();
  control.onRead = () => controller.abort();
  const outcome = expect(stageModArchive(f.source, f.staging, f.release, controller.signal)).rejects.toThrow(
    /abort|cancel/i,
  );
  const worker = await f.worker;
  worker.emit('message', { entries: [{ path: 'Hunger/a', size: 1, kind: 'file' }] });
  worker.emit('message', { path: 'Hunger/a', bytes: Buffer.from('a') });
  worker.emit('message', { done: true });
  await outcome;
  expect(worker.terminate).toHaveBeenCalled();
  expect(await readdir(f.staging)).toEqual([]);
});
it('waits for an in-flight staging write before cleaning up a canceled import', async () => {
  const f = await fixture(),
    controller = new AbortController();
  let writing!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => {
    writing = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  control.onWrite = async () => {
    writing();
    await blocked;
  };
  let settled = false;
  const result = stageModArchive(f.source, f.staging, f.release, controller.signal).finally(() => {
    settled = true;
  });
  const outcome = expect(result).rejects.toThrow(/cancel/i);
  const worker = await f.worker;
  worker.emit('message', { entries: [{ path: 'Hunger/a', size: 1, kind: 'file' }] });
  worker.emit('message', { path: 'Hunger/a', bytes: Buffer.from('a') });
  await entered;
  controller.abort();
  await Promise.resolve();
  expect(settled).toBe(false);
  finish();
  await outcome;
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(await readdir(f.staging)).toEqual([]);
  expect(await readFile(f.source, 'utf8')).toBe('synthetic archive for worker fault injection');
});
it('terminates a stalled worker at the timeout and removes its staging directory', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const outcome = expect(stageModArchive(f.source, f.staging, f.release)).rejects.toThrow(/timed out/i);
  const worker = await f.worker;
  await vi.advanceTimersByTimeAsync(60000);
  await outcome;
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(await readdir(f.staging)).toEqual([]);
});
