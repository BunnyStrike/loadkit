import { makeDirectory } from './filesystem';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, directory, regular } from './paths';
export interface LifetimeLease { started(pid: number | undefined): Promise<void>; release(): Promise<void> }
export interface LifetimeStore { acquire(id: string): Promise<LifetimeLease> }
// Shared by every store in this Electron main process. The supported writer is
// singleton main; cross-process recovery would require a different lock protocol.
const markerOperations = new Map<string, Promise<void>>();
async function withMarker<T>(path: string, operation: () => Promise<T>, rejectBusy = false): Promise<T> {
  const prior = markerOperations.get(path);
  if (prior && rejectBusy) throw new Error('This installation is in use.');
  let unlock!: () => void;
  const current = new Promise<void>(resolve => { unlock = resolve; });
  markerOperations.set(path, current);
  try { await prior; return await operation(); }
  finally { unlock(); if (markerOperations.get(path) === current) markerOperations.delete(path); }
}
/** Durable intent precedes spawn. Unknown intent after a crash deliberately requires recovery. */
export function createLifetimeStore(root: string, alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}): LifetimeStore {
  return { async acquire(id) {
    const path = join(root, `${digest(id)}.json`);
    return withMarker(path, () => acquireMarker(path), true);
  } };
  async function acquireMarker(path: string): Promise<LifetimeLease> {
    await makeDirectory(root); await directory(root);
    async function syncDirectory(path: string) {
      const handle = await open(path, 'r');
      try { await handle.sync(); } catch (error) {
        if (!['EINVAL', 'ENOTSUP', 'EBADF'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      } finally { await handle.close(); }
    }
    await syncDirectory(dirname(root));
    const nonce = randomUUID();
    async function write(destination: string, value: object) {
      const handle = await open(destination, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
      await syncDirectory(root);
    }
    try { await write(path, { nonce, state: 'pending' }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let stale = false;
      try { await regular(path, 4096); const saved = JSON.parse(await readFile(path, 'utf8'));
        stale = saved.state === 'running' && Number.isSafeInteger(saved.pid) && saved.pid > 0 && !alive(saved.pid);
      } catch { /* malformed ownership always blocks */ }
      if (!stale) throw new Error('This installation is in use or needs interrupted-process recovery.');
      await rm(path); await write(path, { nonce, state: 'pending' });
    }
    async function ownerNonce(): Promise<unknown> {
      try { await regular(path, 4096); return (JSON.parse(await readFile(path, 'utf8')) as { nonce?: unknown }).nonce; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    }
    return {
      started: pid => withMarker(path, async () => {
        if (await ownerNonce() !== nonce) throw new Error('The installation lease ownership has changed.');
        if (!pid || !Number.isSafeInteger(pid) || pid < 1) return;
        const temp = `${path}.${nonce}.tmp`;
        try { await write(temp, { nonce, state: 'running', pid }); await rename(temp, path); await syncDirectory(root); }
        finally { await rm(temp, { force: true }); }
      }),
      release: () => withMarker(path, async () => {
        if (await ownerNonce() === nonce) { await rm(path); await syncDirectory(root); }
      }),
    };
  }
}
