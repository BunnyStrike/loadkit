import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';
import type { InstalledMod, ModDevice, ModId } from '../../shared/mods';

// The mods a person added to Loadkit, as part of their account (like pinned games: pinned-games.ts + library.ts).
// The library is per account; what is installed is per device, so each device reports its own. Signed out, mods go
// to a local list that is unioned into the account on the next sign-in. Signed in, a write shows at once, goes to
// the account, and is queued (under the user who made it) when that fails.

/** Matches the server's per-account cap, so the local list never outgrows what the account accepts. */
export const MAX_LOCAL_MODS = 500;
const TIMEOUT_MS = 6000;
const FORGET_TIMEOUT_MS = 3000;
const DEFAULT_REPORT_DELAY_MS = 2000;
const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';

/** `owner` is the user id of the session the write was made under; it is only ever sent under that same user. */
export interface QueuedModWrite { modId: ModId; on: boolean; owner: string }

export interface ModLibrarySyncDeps {
  getToken(): string | null;
  /** The user id behind `token` (null when unknown). Resolved per token so a session switch is never mis-attributed. */
  getOwner(token: string): Promise<string | null>;
  device(): { id: string; name: string };
  /** The signed-out list, newest first. */
  readLocal(): string[];
  writeLocal(ids: string[]): void;
  readQueue(): QueuedModWrite[];
  writeQueue(q: QueuedModWrite[]): void;
  /** The last library read from the account, for the owner it belongs to. */
  readCache(): { owner: string; mods: ModId[] } | null;
  writeCache(c: { owner: string; mods: ModId[] }): void;
  fetchImpl?: typeof fetch;
  base?: string;
  reportDelayMs?: number;
  warn?(message: string): void;
}

export interface ModLibrarySync {
  /** Installing a mod calls this. Signed out it goes to the local list; an id that is not a mod id is ignored. */
  addModToLibrary(modId: ModId): Promise<void>;
  /** Takes the mod out of the library only; it is never called by removing a mod from a device. */
  removeModFromLibrary(modId: ModId): Promise<void>;
  libraryMods(): Promise<ModId[]>;
  modDevices(): Promise<ModDevice[]>;
  /** Send what is queued. Other users' writes stay queued for when they sign in again. */
  flushQueue(): Promise<void>;
  /** Session changed (sign-in, startup, sign-out): flush, then merge the local list into the account if signed in. */
  sessionChanged(): Promise<void>;
  /** Tell the account what this device has installed, soon: calls close together send one report. Never throws. */
  reportDevice(installed: () => Promise<InstalledMod[]>): void;
  /** Sign-out: drop any waiting report, then remove this device from the account. Never throws. */
  forgetDevice(): Promise<void>;
}

type Written = 'sent' | 'queued' | 'refused';

export function createModLibrarySync(deps: ModLibrarySyncDeps): ModLibrarySync {
  const doFetch = deps.fetchImpl ?? fetch;
  const base = deps.base ?? DEFAULT_BASE;
  const warn = (message: string) => { try { deps.warn?.(message); } catch { /* logging must not break a sync */ } };

  /** The HTTP status, or 0 on a network failure/timeout. The timer is not AbortSignal.timeout so it can be driven in tests. */
  async function request(token: string, method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<{ status: number; res?: Response }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${base}/api/me/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      return { status: res.status, res };
    } catch {
      return { status: 0 };
    } finally {
      clearTimeout(timer);
    }
  }
  const ok = (status: number) => status >= 200 && status < 300;

  async function fetchAccount(token: string): Promise<{ libraryMods: ModId[]; modDevices: ModDevice[] } | null> {
    const { status, res } = await request(token, 'GET', 'library');
    if (!res || !ok(status)) return null;
    try {
      const data = (await res.json()) as { libraryMods?: unknown; modDevices?: unknown };
      const mods = Array.isArray(data.libraryMods) ? data.libraryMods : [];
      const devices = Array.isArray(data.modDevices) ? data.modDevices : [];
      return {
        libraryMods: mods.map((m: { modId?: unknown }) => m?.modId).filter((id): id is string => typeof id === 'string' && MOD_ID_PATTERN.test(id)),
        modDevices: devices.filter((d): d is ModDevice => typeof d?.deviceId === 'string' && typeof d.deviceName === 'string' && Array.isArray(d.mods) && typeof d.reportedAt === 'string'),
      };
    } catch {
      return null;
    }
  }

  // Everything that sends or changes the queue runs one at a time, so presses reach the account in order and a flush
  // never races a press for the same mod.
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  }

  const withMod = (mods: ModId[], modId: ModId, on: boolean) => (on ? [modId, ...mods.filter(m => m !== modId)] : mods.filter(m => m !== modId));
  /** `mods` as the account will have them once what is still queued for `owner` is sent. */
  const withPending = (mods: ModId[], owner: string) => deps.readQueue().filter(w => w.owner === owner).reduce((acc, w) => withMod(acc, w.modId, w.on), mods);
  function changeCache(owner: string, modId: ModId, on: boolean): void {
    const cache = deps.readCache();
    if (cache?.owner === owner) deps.writeCache({ owner, mods: withMod(cache.mods, modId, on) });
  }

  /** Apply to the cache now, then send; a failure queues it (latest press for a mod wins), a refusal (400 bad id, 409 over the cap) rolls it back. */
  function write(token: string, owner: string, modId: ModId, on: boolean): Promise<Written> {
    changeCache(owner, modId, on);
    return serial(async () => {
      deps.writeQueue(deps.readQueue().filter(w => !(w.owner === owner && w.modId === modId)));
      const { status } = await request(token, 'POST', 'library-mods', { modId, on });
      if (ok(status)) return 'sent';
      if (status === 400 || status === 409) {
        if (on) changeCache(owner, modId, false);
        return 'refused';
      }
      deps.writeQueue([...deps.readQueue(), { modId, on, owner }]);
      return 'queued';
    });
  }

  const readLocal = () => deps.readLocal().filter(id => MOD_ID_PATTERN.test(id));

  async function set(modId: ModId, on: boolean): Promise<void> {
    if (!MOD_ID_PATTERN.test(modId)) return;
    const token = deps.getToken();
    const owner = token ? await deps.getOwner(token) : null;
    // Signed out, or no way to say whose account this is: keep it local; it is merged when the owner is known.
    if (!token || !owner) {
      const rest = readLocal().filter(m => m !== modId);
      deps.writeLocal((on ? [modId, ...rest] : rest).slice(0, MAX_LOCAL_MODS));
      return;
    }
    await write(token, owner, modId, on);
  }

  function flushQueue(): Promise<void> {
    return serial(async () => {
      const pending = deps.readQueue();
      const token = deps.getToken();
      if (pending.length === 0 || !token) return;
      const owner = await deps.getOwner(token);
      if (!owner) return;
      const keep: QueuedModWrite[] = [];
      for (const w of pending) {
        // Re-checked before each send: the session may have switched while we were sending.
        if (w.owner !== owner || deps.getToken() !== token) { keep.push(w); continue; }
        const { status } = await request(token, 'POST', 'library-mods', { modId: w.modId, on: w.on });
        if (ok(status)) continue;
        if (status === 400 || status === 409) { if (w.on) changeCache(owner, w.modId, false); continue; }
        keep.push(w);
      }
      deps.writeQueue(keep);
    });
  }

  let merging: Promise<void> | null = null;
  /** Union the signed-out list into the account: send only the missing mods (oldest first, so the newest stays newest) and
   *  clear what the account has confirmed or queued. A mod the account refuses stays local. Nothing happens if the account can't be read. */
  function mergeLocal(): Promise<void> {
    if (merging) return merging;
    merging = (async () => {
      const local = readLocal();
      const token = deps.getToken();
      if (local.length === 0 || !token) return;
      const owner = await deps.getOwner(token);
      if (!owner) return;
      const account = await fetchAccount(token);
      if (!account) return;
      const have = new Set(withPending(account.libraryMods, owner));
      const handled = new Set<string>(have);
      for (const modId of local.filter(m => !have.has(m)).reverse())
        if ((await write(token, owner, modId, true)) !== 'refused') handled.add(modId);
      deps.writeLocal(readLocal().filter(m => !handled.has(m)));
    })().finally(() => { merging = null; });
    return merging;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let reader: (() => Promise<InstalledMod[]>) | undefined;
  /** The PUT on its way (not the scan before it, which sign-out need not wait for). */
  let sending: Promise<void> | undefined;
  /** Bumped by sign-out: a report that began before it must not be sent after it. */
  let generation = 0;

  async function sendReport(read: () => Promise<InstalledMod[]>): Promise<void> {
    const token = deps.getToken();
    if (!token) return;
    const gen = generation;
    try {
      const mods = await read();
      if (gen !== generation || deps.getToken() !== token) return;
      const { id, name } = deps.device();
      const put = request(token, 'PUT', `mod-devices/${id}`, { deviceName: name, mods });
      sending = put.then(() => undefined);
      const { status } = await put;
      if (!ok(status)) warn(`mod device report failed (${status || 'offline'}); it is sent again on the next change`);
    } catch (e) {
      warn(`mod device report skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    addModToLibrary: modId => set(modId, true),
    removeModFromLibrary: modId => set(modId, false),
    flushQueue,

    async libraryMods() {
      const token = deps.getToken();
      if (!token) return readLocal();
      const owner = await deps.getOwner(token);
      if (!owner) return readLocal();
      await tail; // a press still being sent would otherwise be missing from what the account answers
      const account = await fetchAccount(token);
      if (deps.getToken() !== token) return [];
      if (account) {
        deps.writeCache({ owner, mods: account.libraryMods });
        if (deps.readQueue().some(w => w.owner === owner)) void flushQueue();
        return withPending(account.libraryMods, owner);
      }
      const cache = deps.readCache();
      return withPending(cache?.owner === owner ? cache.mods : [], owner);
    },

    async modDevices() {
      const token = deps.getToken();
      if (!token) return [];
      const account = await fetchAccount(token);
      return account && deps.getToken() === token ? account.modDevices : [];
    },

    async sessionChanged() {
      await flushQueue();
      await mergeLocal();
    },

    reportDevice(installed) {
      reader = installed;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const read = reader;
        reader = undefined;
        if (read) void sendReport(read);
      }, deps.reportDelayMs ?? DEFAULT_REPORT_DELAY_MS);
      timer.unref?.();
    },

    async forgetDevice() {
      generation++;
      if (timer) clearTimeout(timer);
      timer = undefined;
      reader = undefined;
      const token = deps.getToken();
      if (!token) return;
      // A report already on its way must land before the delete, or it would put the device back.
      await sending;
      const { status } = await request(token, 'DELETE', `mod-devices/${deps.device().id}`, undefined, FORGET_TIMEOUT_MS);
      if (!ok(status)) warn(`could not remove this device from the account on sign-out (${status || 'offline'})`);
    },
  };
}
