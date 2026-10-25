import { createHash } from 'node:crypto';
import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';
import type { InstalledMod, ModDevice, ModId } from '../../shared/mods';

// The mods a person added to Loadkit, as part of their account (like pinned games: pinned-games.ts + library.ts).
// The library is per account; what is installed is per device, so each device reports its own. Signed out, mods go
// to a local list that is unioned into the account on the next sign-in. Signed in, a write shows at once, goes to
// the account, and is queued (under the user who made it) when that fails. A signed-in write whose account owner is
// not known yet is held with its session and goes to that session's account or nowhere.

/** Matches the server's per-account cap, so the local list never outgrows what the account accepts. */
export const MAX_LOCAL_MODS = 500;
const TIMEOUT_MS = 6000;
/** Sign-out waits this long in all for the device to be removed, including a report still on its way. */
const FORGET_DEADLINE_MS = 3000;
const FORGET_MIN_REQUEST_MS = 500;
const DEFAULT_REPORT_DELAY_MS = 2000;
const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const HELD = 'session:';

/** `owner` is the user id of the session the write was made under; it is only ever sent under that same user.
 *  While that user is not known yet it is `session:<token fingerprint>` instead (a held write). */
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
  /** The mods installed on this device (rejects when that cannot be read). Absent: no backfill. */
  installedModIds?(): Promise<ModId[]>;
  /** Whether this owner's installed mods were already added to their library, so a removal made later is never undone. */
  backfillDone(owner: string): boolean;
  markBackfilled(owner: string): void;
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
  /** Session changed (sign-in, startup, sign-out): flush, merge the local list into the account, backfill what is installed. */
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
  /** What tells one session from another when the user behind it is not known. */
  const sessionTag = (token: string) => HELD + createHash('sha256').update(token).digest('hex');
  const isHeld = (w: QueuedModWrite) => w.owner.startsWith(HELD);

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
    } catch (e) {
      warn(`the account library could not be read: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  // Writes and flushes for one account run one at a time, so presses reach it in order and a flush never races a press
  // for the same mod. Accounts do not wait for each other.
  const tails = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (tails.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return run;
  }

  const withMod = (mods: ModId[], modId: ModId, on: boolean) => (on ? [modId, ...mods.filter(m => m !== modId)] : mods.filter(m => m !== modId));
  /** `mods` as the account will have them once what is still queued for `owner` (or held for that session) is sent. */
  const withPending = (mods: ModId[], owner: string) => deps.readQueue().filter(w => w.owner === owner).reduce((acc, w) => withMod(acc, w.modId, w.on), mods);
  function changeCache(owner: string, modId: ModId, on: boolean): void {
    const cache = deps.readCache();
    if (cache?.owner === owner) deps.writeCache({ owner, mods: withMod(cache.mods, modId, on) });
  }
  const sameWrite = (a: QueuedModWrite, b: QueuedModWrite) => a.owner === b.owner && a.modId === b.modId && a.on === b.on;

  /** Apply to the cache now, then send; a failure queues it (latest press for a mod wins), a refusal (400 bad id, 409 over the cap) rolls it back. */
  function write(token: string, owner: string, modId: ModId, on: boolean): Promise<Written> {
    changeCache(owner, modId, on);
    return serial(owner, async () => {
      // This press is the newest for the mod: older ones for it, including any held for this session, are void.
      const tag = sessionTag(token);
      deps.writeQueue(deps.readQueue().filter(w => !((w.owner === owner || w.owner === tag) && w.modId === modId)));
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
  /** The same press, kept with its session until that session's owner is known. */
  function hold(tag: string, modId: ModId, on: boolean): Promise<void> {
    return serial(tag, async () => {
      deps.writeQueue([...deps.readQueue().filter(w => !(w.owner === tag && w.modId === modId)), { modId, on, owner: tag }]);
    });
  }

  const readLocal = () => deps.readLocal().filter(id => MOD_ID_PATTERN.test(id));

  async function set(modId: ModId, on: boolean): Promise<void> {
    if (!MOD_ID_PATTERN.test(modId)) return;
    const token = deps.getToken();
    if (!token) {
      const rest = readLocal().filter(m => m !== modId);
      deps.writeLocal((on ? [modId, ...rest] : rest).slice(0, MAX_LOCAL_MODS));
      return;
    }
    const owner = await deps.getOwner(token);
    // Signed in, but whose account this is cannot be told yet: it waits with this session (never in the signed-out list,
    // which would let it be merged into whichever account signs in next).
    if (!owner) return hold(sessionTag(token), modId, on);
    await write(token, owner, modId, on);
  }

  /** Held writes of a session that is over: they were made for an account that was never identified, so they are dropped. */
  function dropStaleHeld(token: string | null): void {
    const queue = deps.readQueue();
    const tag = token ? sessionTag(token) : null;
    const stale = queue.filter(w => isHeld(w) && w.owner !== tag);
    if (stale.length === 0) return;
    deps.writeQueue(queue.filter(w => !stale.includes(w)));
    warn(`dropped ${stale.length} mod library change(s) (${stale.map(w => `${w.on ? '+' : '-'}${w.modId}`).join(', ')}) made in a session whose account was never identified`);
  }

  async function flushQueue(): Promise<void> {
    const token = deps.getToken();
    dropStaleHeld(token);
    if (!token || deps.readQueue().length === 0) return;
    const owner = await deps.getOwner(token);
    if (!owner || deps.getToken() !== token) return;
    await serial(owner, async () => {
      // Writes held for this session now know their account (the latest press for a mod wins).
      const tag = sessionTag(token);
      const queue = deps.readQueue();
      if (queue.some(w => w.owner === tag))
        deps.writeQueue(queue.flatMap(w => (w.owner !== tag ? [w] : queue.some(o => o.owner === owner && o.modId === w.modId) ? [] : [{ ...w, owner }])));
      const mine = deps.readQueue().filter(w => w.owner === owner);
      const done: QueuedModWrite[] = [];
      for (const w of mine) {
        // Re-checked before each send: the session may have switched while we were sending.
        if (deps.getToken() !== token) break;
        const { status } = await request(token, 'POST', 'library-mods', { modId: w.modId, on: w.on });
        if (ok(status)) done.push(w);
        else if (status === 400 || status === 409) { if (w.on) changeCache(owner, w.modId, false); done.push(w); }
      }
      deps.writeQueue(deps.readQueue().filter(w => !done.some(d => sameWrite(d, w))));
    });
  }

  const merging = new Map<string, Promise<void>>();
  /** Union the signed-out list into the account: send only the missing mods (oldest first, so the newest stays newest) and
   *  clear what the account has confirmed or queued. A mod the account refuses stays local. Nothing happens if the account
   *  can't be read, and a merge whose session ended meanwhile clears nothing. */
  async function mergeLocal(): Promise<void> {
    const token = deps.getToken();
    if (!token || readLocal().length === 0) return;
    const owner = await deps.getOwner(token);
    if (!owner || deps.getToken() !== token) return;
    const running = merging.get(owner);
    if (running) return running;
    const merge = (async () => {
      const local = readLocal();
      const account = await fetchAccount(token);
      if (!account) return;
      const have = new Set(withPending(account.libraryMods, owner));
      const handled = new Set<string>(have);
      for (const modId of local.filter(m => !have.has(m)).reverse())
        if ((await write(token, owner, modId, true)) !== 'refused') handled.add(modId);
      if (deps.getToken() !== token) return;
      deps.writeLocal(readLocal().filter(m => !handled.has(m)));
    })().finally(() => { merging.delete(owner); });
    merging.set(owner, merge);
    return merge;
  }

  const backfilling = new Map<string, Promise<void>>();
  /** Once per owner: add every mod already installed here to that account's library (installs before this existed never
   *  joined it). The owner is then recorded, so a mod removed from the library later is never added back. */
  async function backfill(): Promise<void> {
    const token = deps.getToken();
    if (!token || !deps.installedModIds) return;
    const owner = await deps.getOwner(token);
    if (!owner || deps.getToken() !== token || deps.backfillDone(owner)) return;
    const running = backfilling.get(owner);
    if (running) return running;
    const read = deps.installedModIds;
    const run = (async () => {
      let installed: ModId[];
      try {
        installed = await read();
      } catch (e) {
        warn(`could not tell which mods are installed, so none were added to the library yet: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      for (const modId of installed.filter(m => MOD_ID_PATTERN.test(m))) await write(token, owner, modId, true);
      deps.markBackfilled(owner);
    })().finally(() => { backfilling.delete(owner); });
    backfilling.set(owner, run);
    return run;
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
      // Unknown account: what this session has changed so far, on top of nothing.
      if (!owner) return withPending([], sessionTag(token));
      await tails.get(owner); // a press still being sent would otherwise be missing from what the account answers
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
      await backfill();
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
      const started = Date.now();
      // A report already on its way should land before the delete, or it would put the device back; but not for long.
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([sending, new Promise<void>(resolve => { giveUp = setTimeout(resolve, FORGET_DEADLINE_MS); })]);
      clearTimeout(giveUp);
      const left = Math.max(FORGET_MIN_REQUEST_MS, FORGET_DEADLINE_MS - (Date.now() - started));
      const { status } = await request(token, 'DELETE', `mod-devices/${deps.device().id}`, undefined, left);
      if (!ok(status)) warn(`could not remove this device from the account on sign-out (${status || 'offline'})`);
    },
  };
}
