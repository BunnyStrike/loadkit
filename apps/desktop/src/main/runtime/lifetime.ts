import { makeDirectory } from './filesystem';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { uptime } from 'node:os';
import { digest, directory, regular } from './paths';
export interface LifetimeLease { started(pid: number | undefined): Promise<void>; release(): Promise<void> }
export interface LifetimeStore { acquire(id: string): Promise<LifetimeLease> }
/** Which boot of the machine wrote a marker: the Linux boot_id, or (elsewhere) the boot time in epoch seconds. */
export type BootIdentity = { kind: 'linux'; id: string } | { kind: 'time'; at: number };
export interface LifetimeStoreOptions { instance?: string; boot?: () => Promise<BootIdentity | undefined> }
// Shared by every store in this Electron main process. The supported writer is
// singleton main; cross-process recovery would require a different lock protocol.
const markerOperations = new Map<string, Promise<void>>();
// Stamped on every marker. main holds requestSingleInstanceLock, so a marker
// stamped with any other instance was written by a Loadkit process that is gone.
const processInstance = randomUUID();
// Boot time derived from uptime jitters by a second or so; two minutes absorbs
// that and clock nudges while still far shorter than any real reboot cycle.
const BOOT_TIME_TOLERANCE_SECONDS = 120;
export async function readBootIdentity(): Promise<BootIdentity | undefined> {
  try {
    if (process.platform === 'linux') {
      const id = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
      return id ? { kind: 'linux', id } : undefined;
    }
    const at = Math.round(Date.now() / 1000 - uptime());
    return Number.isSafeInteger(at) ? { kind: 'time', at } : undefined;
  } catch { return undefined; }
}
function savedBoot(value: unknown): BootIdentity | undefined {
  const boot = value as Partial<{ kind: unknown; id: unknown; at: unknown }> | null | undefined;
  if (boot?.kind === 'linux' && typeof boot.id === 'string' && boot.id) return { kind: 'linux', id: boot.id };
  if (boot?.kind === 'time' && Number.isSafeInteger(boot.at)) return { kind: 'time', at: boot.at as number };
  return undefined;
}
/** True only when both boots are known, comparable and clearly different. */
function differentBoot(saved: BootIdentity | undefined, current: BootIdentity | undefined) {
  if (!saved || !current || saved.kind !== current.kind) return false;
  if (saved.kind === 'linux' && current.kind === 'linux') return saved.id !== current.id;
  if (saved.kind === 'time' && current.kind === 'time') return Math.abs(saved.at - current.at) > BOOT_TIME_TOLERANCE_SECONDS;
  return false;
}
async function withMarker<T>(path: string, operation: () => Promise<T>, rejectBusy = false): Promise<T> {
  const prior = markerOperations.get(path);
  if (prior && rejectBusy) throw new Error('This installation is in use.');
  let unlock!: () => void;
  const current = new Promise<void>(resolve => { unlock = resolve; });
  markerOperations.set(path, current);
  try { await prior; return await operation(); }
  finally { unlock(); if (markerOperations.get(path) === current) markerOperations.delete(path); }
}
/**
 * Durable intent precedes spawn. An existing marker is stale, and replaced, only when:
 * - pending, and stamped by a different Loadkit instance or by no instance (the
 *   earlier format). Singleton main means that writer has exited; this process's
 *   own concurrent use is already serialized by markerOperations and process.ts.
 * - running, and recorded in an earlier boot of the machine (the pid may now be
 *   reused) or its pid is gone. A marker without a boot falls back to the pid alone.
 * A pending marker from this instance, a live game from this boot, and malformed
 * ownership all still block.
 */
export function createLifetimeStore(root: string, alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}, options: LifetimeStoreOptions = {}): LifetimeStore {
  const instance = options.instance ?? processInstance;
  const readBoot = options.boot ?? readBootIdentity;
  let bootRead: Promise<BootIdentity | undefined> | undefined;
  const currentBoot = () => bootRead ??= readBoot().catch(() => undefined);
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
    const boot = await currentBoot();
    const stamp = { instance, ...(boot ? { boot } : {}) };
    try { await write(path, { nonce, state: 'pending', ...stamp }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let stale = false;
      try { await regular(path, 4096); const saved = JSON.parse(await readFile(path, 'utf8'));
        if (saved.state === 'pending') stale = saved.instance === undefined || (typeof saved.instance === 'string' && saved.instance !== instance);
        else if (saved.state === 'running' && Number.isSafeInteger(saved.pid) && saved.pid > 0) {
          stale = differentBoot(savedBoot(saved.boot), boot) || !alive(saved.pid);
        }
      } catch { /* malformed ownership always blocks */ }
      if (!stale) throw new Error('This installation is in use or needs interrupted-process recovery.');
      await rm(path); await write(path, { nonce, state: 'pending', ...stamp });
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
        try { await write(temp, { nonce, state: 'running', pid, ...stamp }); await rename(temp, path); await syncDirectory(root); }
        finally { await rm(temp, { force: true }); }
      }),
      release: () => withMarker(path, async () => {
        if (await ownerNonce() === nonce) { await rm(path); await syncDirectory(root); }
      }),
    };
  }
}
