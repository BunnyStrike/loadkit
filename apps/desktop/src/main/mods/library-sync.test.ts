// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createModLibrarySync, type ModLibrarySyncDeps, type QueuedModWrite } from './library-sync';
import type { InstalledMod } from '../../shared/mods';

interface Server {
  mods: string[]; // newest first
  devices: Map<string, { deviceName: string; mods: InstalledMod[] }>;
}
function harness(opts: { token?: string | null; owners?: Record<string, string | null> } = {}) {
  const w = {
    token: opts.token === undefined ? ('tokA' as string | null) : opts.token,
    owners: { tokA: 'userA', tokB: 'userB', ...opts.owners } as Record<string, string | null>,
    local: [] as string[],
    queue: [] as QueuedModWrite[],
    cache: null as { owner: string; mods: string[] } | null,
    offline: false,
    postStatus: undefined as number | undefined,
    servers: { userA: { mods: [], devices: new Map() }, userB: { mods: [], devices: new Map() } } as Record<string, Server>,
    calls: [] as { method: string; path: string; token: string; body?: unknown }[],
    warnings: [] as string[],
    installed: [] as string[],
    installedError: null as Error | null,
    backfilled: [] as string[],
    scans: 0,
  };
  const ownerOfToken = (t: string) => ({ tokA: 'userA', tokB: 'userB' })[t as 'tokA' | 'tokB'] as string;
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace('https://x', '');
    const token = String(new Headers(init?.headers).get('authorization')).replace('Bearer ', '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    w.calls.push({ method, path, token, body });
    if (w.offline) throw new Error('offline');
    const server = w.servers[ownerOfToken(token)];
    if (path === '/api/me/library')
      return Response.json({
        favorites: [],
        recent: [],
        pinnedGames: [],
        libraryMods: server.mods.map((modId) => ({ modId, addedAt: '2026-10-25T00:00:00.000Z' })),
        modDevices: [...server.devices].map(([deviceId, d]) => ({ deviceId, ...d, reportedAt: '2026-10-25T00:00:00.000Z' })),
      });
    if (w.postStatus && method === 'POST') return new Response(null, { status: w.postStatus });
    if (path === '/api/me/library-mods') {
      const b = body as { modId: string; on: boolean };
      server.mods = b.on ? [b.modId, ...server.mods.filter((m) => m !== b.modId)] : server.mods.filter((m) => m !== b.modId);
      return new Response(null, { status: 204 });
    }
    const device = /^\/api\/me\/mod-devices\/(.+)$/.exec(path)?.[1];
    if (device && method === 'PUT') {
      server.devices.set(device, body as never);
      return new Response(null, { status: 204 });
    }
    if (device && method === 'DELETE') {
      server.devices.delete(device);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  });
  const deps: ModLibrarySyncDeps = {
    getToken: () => w.token,
    getOwner: async (t) => w.owners[t] ?? null,
    device: () => ({ id: '8a1c4e2f-0000-4000-8000-000000000001', name: 'Steam Deck' }),
    readLocal: () => w.local,
    writeLocal: (ids) => void (w.local = ids),
    readQueue: () => w.queue,
    writeQueue: (q) => void (w.queue = q),
    readCache: () => w.cache,
    writeCache: (c) => void (w.cache = c),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    base: 'https://x',
    installedModIds: async () => {
      w.scans++;
      if (w.installedError) throw w.installedError;
      return w.installed;
    },
    backfillDone: (owner) => w.backfilled.includes(owner),
    markBackfilled: (owner) => void w.backfilled.push(owner),
    reportDelayMs: 1000,
    warn: (m) => w.warnings.push(m),
  };
  return { w, deps, sync: createModLibrarySync(deps), fetchImpl };
}
const posts = (w: ReturnType<typeof harness>['w']) => w.calls.filter((c) => c.path === '/api/me/library-mods').map((c) => c.body);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('signed out, adds and removals go to the local list (newest first) and nothing is sent', async () => {
  const { w, sync, fetchImpl } = harness({ token: null });
  await sync.addModToLibrary('they-hunger');
  await sync.addModToLibrary('opposing-force');
  await sync.addModToLibrary('they-hunger');
  expect(w.local).toEqual(['they-hunger', 'opposing-force']);
  expect(await sync.libraryMods()).toEqual(['they-hunger', 'opposing-force']);
  await sync.removeModFromLibrary('opposing-force');
  expect(w.local).toEqual(['they-hunger']);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('ignores a mod id that is not a mod id', async () => {
  const { w, sync } = harness();
  for (const bad of ['', 'A', '../etc', 'has space', 'x'.repeat(50)]) {
    await sync.addModToLibrary(bad);
    await sync.removeModFromLibrary(bad);
  }
  expect(w.calls).toEqual([]);
  expect(w.local).toEqual([]);
});

it('on sign-in, the local list is unioned into the account: only the missing mods are sent, oldest first, and the file is cleared', async () => {
  const { w, sync } = harness({ token: null });
  for (const id of ['mod-a', 'mod-b', 'mod-c']) await sync.addModToLibrary(id); // local: c, b, a
  w.servers.userA.mods = ['mod-b', 'mod-z'];
  w.token = 'tokA';
  await sync.sessionChanged();
  expect(posts(w)).toEqual([{ modId: 'mod-a', on: true }, { modId: 'mod-c', on: true }]);
  expect(w.servers.userA.mods.sort()).toEqual(['mod-a', 'mod-b', 'mod-c', 'mod-z']);
  expect(w.local).toEqual([]);
  expect(await sync.libraryMods()).toEqual(w.servers.userA.mods);
});

it('keeps a local mod the account refused, and tries only that one again next time', async () => {
  const { w, sync } = harness({ token: null });
  await sync.addModToLibrary('mod-a');
  w.token = 'tokA';
  w.postStatus = 409;
  await sync.sessionChanged();
  expect(w.local).toEqual(['mod-a']);
  expect(w.queue).toEqual([]);
  w.postStatus = undefined;
  await sync.sessionChanged();
  expect(w.local).toEqual([]);
  expect(w.servers.userA.mods).toEqual(['mod-a']);
});

it('does not merge when the account cannot be read, and leaves the local list alone', async () => {
  const { w, sync } = harness({ token: null });
  await sync.addModToLibrary('mod-a');
  w.token = 'tokA';
  w.offline = true;
  await sync.sessionChanged();
  expect(w.local).toEqual(['mod-a']);
  expect(w.queue).toEqual([]);
});

it('does not merge into an account whose owner is unknown', async () => {
  const { w, sync } = harness({ token: null, owners: { tokA: null } });
  await sync.addModToLibrary('mod-a');
  w.token = 'tokA';
  await sync.sessionChanged();
  expect(w.local).toEqual(['mod-a']);
  expect(posts(w)).toEqual([]);
});

it('signed in, an add is sent and shown at once; a failure queues it under its owner and the next flush sends it', async () => {
  const { w, sync } = harness();
  await sync.addModToLibrary('mod-a');
  expect(w.servers.userA.mods).toEqual(['mod-a']);
  expect(w.local).toEqual([]);
  await sync.libraryMods(); // reads the account, so the offline answer below has a base to start from
  w.offline = true;
  await sync.addModToLibrary('mod-b');
  expect(w.queue).toEqual([{ modId: 'mod-b', on: true, owner: 'userA' }]);
  expect(await sync.libraryMods()).toEqual(['mod-b', 'mod-a']); // offline: the cache plus what is waiting
  w.offline = false;
  await sync.flushQueue();
  expect(w.queue).toEqual([]);
  expect(w.servers.userA.mods).toEqual(['mod-b', 'mod-a']);
});

it('the latest press for a mod wins over an older queued one', async () => {
  const { w, sync } = harness();
  w.offline = true;
  await sync.addModToLibrary('mod-a');
  await sync.removeModFromLibrary('mod-a');
  await sync.addModToLibrary('mod-a');
  expect(w.queue).toEqual([{ modId: 'mod-a', on: true, owner: 'userA' }]);
  w.offline = false;
  await sync.removeModFromLibrary('mod-a');
  expect(w.queue).toEqual([]);
  expect(posts(w).at(-1)).toEqual({ modId: 'mod-a', on: false });
});

it('removing from the library removes it from the account', async () => {
  const { w, sync } = harness();
  w.servers.userA.mods = ['mod-a', 'mod-b'];
  await sync.removeModFromLibrary('mod-a');
  expect(w.servers.userA.mods).toEqual(['mod-b']);
});

it("a write queued for one account is never sent under another", async () => {
  const { w, sync } = harness();
  w.offline = true;
  await sync.addModToLibrary('mod-a');
  w.offline = false;
  w.token = 'tokB';
  await sync.flushQueue();
  expect(w.servers.userB.mods).toEqual([]);
  expect(w.servers.userA.mods).toEqual([]);
  expect(w.queue).toEqual([{ modId: 'mod-a', on: true, owner: 'userA' }]);
  expect(await sync.libraryMods()).toEqual([]); // B does not see A's waiting add
  w.token = 'tokA';
  await sync.flushQueue();
  expect(w.servers.userA.mods).toEqual(['mod-a']);
  expect(w.queue).toEqual([]);
});

it('keeps a signed-in add with its session while the owner is unknown: never in the signed-out list, never sent yet', async () => {
  const { w, sync } = harness({ owners: { tokA: null } });
  await sync.addModToLibrary('mod-a');
  expect(w.local).toEqual([]);
  expect(w.queue).toEqual([{ modId: 'mod-a', on: true, owner: expect.stringMatching(/^session:[0-9a-f]{64}$/) }]);
  expect(w.calls).toEqual([]);
  expect(await sync.libraryMods()).toEqual(['mod-a']); // still shown to the person who made it
});

it('sends a held add to its own account once that session\'s owner resolves', async () => {
  const { w, sync } = harness({ owners: { tokA: null } });
  await sync.addModToLibrary('mod-a');
  await sync.addModToLibrary('mod-b');
  await sync.removeModFromLibrary('mod-a');
  w.owners.tokA = 'userA';
  await sync.flushQueue();
  expect(w.servers.userA.mods).toEqual(['mod-b']);
  expect(posts(w)).toEqual([{ modId: 'mod-b', on: true }, { modId: 'mod-a', on: false }]);
  expect(w.queue).toEqual([]);
  expect(w.servers.userB.mods).toEqual([]);
});

it('the newest press wins over one still held: a held add is not sent after a later removal', async () => {
  const { w, sync } = harness({ owners: { tokA: null } });
  await sync.addModToLibrary('mod-x'); // held: the account is not known yet
  w.owners.tokA = 'userA';
  await sync.removeModFromLibrary('mod-x'); // the account is known now, and this is the newer press
  expect(w.queue).toEqual([]);
  await sync.flushQueue();
  expect(posts(w)).toEqual([{ modId: 'mod-x', on: false }]);
  expect(w.servers.userA.mods).toEqual([]);
  expect(await sync.libraryMods()).toEqual([]);
});

it('drops a held add, with a warning, when that session ends: the next account never gets it', async () => {
  const { w, sync } = harness({ owners: { tokA: null } });
  await sync.addModToLibrary('mod-a');
  w.token = null; // A signs out
  await sync.sessionChanged();
  expect(w.queue).toEqual([]);
  expect(w.warnings.some(m => /mod-a/.test(m))).toBe(true);
  w.token = 'tokB'; // B signs in
  await sync.sessionChanged();
  expect(w.calls.filter(c => c.method === 'POST')).toEqual([]);
  expect(w.servers.userB.mods).toEqual([]);
  expect(w.local).toEqual([]);
});

it('drops a held add when a different session is signed in, even with no sign-out in between', async () => {
  const { w, sync } = harness({ owners: { tokA: null } });
  await sync.addModToLibrary('mod-a');
  w.token = 'tokB';
  await sync.flushQueue();
  expect(w.queue).toEqual([]);
  expect(w.calls.filter(c => c.method === 'POST')).toEqual([]);
});

it('backfills the mods already installed into the account once per owner, and never undoes a later removal', async () => {
  const { w, sync } = harness();
  w.installed = ['mod-a', 'mod-b'];
  await sync.sessionChanged();
  expect(w.servers.userA.mods.sort()).toEqual(['mod-a', 'mod-b']);
  expect(w.backfilled).toEqual(['userA']);
  expect(w.scans).toBe(1);
  await sync.removeModFromLibrary('mod-a');
  await sync.sessionChanged(); // the same owner signs in again
  expect(w.servers.userA.mods).toEqual(['mod-b']);
  expect(w.scans).toBe(1);
  w.token = 'tokB'; // a different owner gets their own backfill
  await sync.sessionChanged();
  expect(w.servers.userB.mods.sort()).toEqual(['mod-a', 'mod-b']);
  expect(w.backfilled).toEqual(['userA', 'userB']);
});

it('backfills nothing, and tries again later, when it cannot tell what is installed or whose account this is', async () => {
  const { w, sync } = harness();
  w.installed = ['mod-a', 'mod-b'];
  w.installedError = new Error('scan failed');
  await sync.sessionChanged();
  expect(w.backfilled).toEqual([]);
  expect(w.warnings.length).toBe(1);
  w.installedError = null;
  w.owners.tokA = null;
  await sync.sessionChanged();
  expect(w.backfilled).toEqual([]);
  w.owners.tokA = 'userA';
  await sync.sessionChanged();
  expect(w.backfilled).toEqual(['userA']);
  expect(w.servers.userA.mods.sort()).toEqual(['mod-a', 'mod-b']);
});

it('backfill while offline queues the adds and still counts as done', async () => {
  const { w, sync } = harness();
  w.installed = ['mod-a', 'mod-b'];
  w.offline = true;
  await sync.sessionChanged();
  expect(w.queue.map(q => q.modId).sort()).toEqual(['mod-a', 'mod-b']);
  expect(w.backfilled).toEqual(['userA']);
});

function gate() {
  let open!: () => void;
  const passed = new Promise<void>(r => (open = r));
  return { open, passed };
}

it("a merge that finishes after its session ended clears nothing from the local list", async () => {
  const { w, sync, fetchImpl } = harness({ token: null });
  await sync.addModToLibrary('mod-x');
  w.token = 'tokA';
  const g = gate();
  const real = fetchImpl.getMockImplementation()!;
  fetchImpl.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') await g.passed;
    return real(url, init);
  });
  const merging = sync.sessionChanged();
  await vi.advanceTimersByTimeAsync(0);
  w.token = null; // signed out while the POST is on its way
  g.open();
  await merging;
  expect(w.local).toEqual(['mod-x']);
});

it("a session change starts that owner's own merge instead of waiting for the old owner's", async () => {
  const { w, sync, fetchImpl } = harness({ token: null });
  await sync.addModToLibrary('mod-x');
  w.token = 'tokA';
  const g = gate();
  const real = fetchImpl.getMockImplementation()!;
  fetchImpl.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && new Headers(init.headers).get('authorization') === 'Bearer tokA') await g.passed;
    return real(url, init);
  });
  const first = sync.sessionChanged();
  await vi.advanceTimersByTimeAsync(0);
  w.token = 'tokB';
  await sync.sessionChanged();
  expect(w.servers.userB.mods).toContain('mod-x');
  g.open();
  await first;
});

it('sign-out waits about 3 seconds at most for the delete, even behind a report that never answers', async () => {
  const { w, sync, fetchImpl } = harness();
  const methods: string[] = [];
  fetchImpl.mockImplementation((_url: string, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET');
    if (init?.method === 'PUT') return new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  sync.reportDevice(async () => installed);
  await vi.advanceTimersByTimeAsync(1000); // the PUT is now hanging
  let done = false;
  const forgetting = sync.forgetDevice().then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(2900);
  expect(done).toBe(false);
  expect(methods).toEqual(['PUT']);
  await vi.advanceTimersByTimeAsync(600);
  await forgetting;
  expect(methods).toEqual(['PUT', 'DELETE']);
});

it('drops a refused add from the queue and from what is shown', async () => {
  const { w, sync } = harness();
  w.postStatus = 409;
  await sync.addModToLibrary('mod-a');
  expect(w.queue).toEqual([]);
  expect(await sync.libraryMods()).toEqual([]);
});

it('lists the account library, newest first, and remembers it for offline', async () => {
  const { w, sync } = harness();
  w.servers.userA.mods = ['mod-c', 'mod-b', 'mod-a'];
  expect(await sync.libraryMods()).toEqual(['mod-c', 'mod-b', 'mod-a']);
  expect(w.cache).toEqual({ owner: 'userA', mods: ['mod-c', 'mod-b', 'mod-a'] });
  w.offline = true;
  expect(await sync.libraryMods()).toEqual(['mod-c', 'mod-b', 'mod-a']);
  w.token = 'tokB';
  expect(await sync.libraryMods()).toEqual([]); // another account never sees A's cache
});

it('lists the devices on the account, and none when signed out or offline', async () => {
  const { w, sync } = harness();
  w.servers.userA.devices.set('dev-1', { deviceName: 'Mac', mods: [{ modId: 'mod-a', releaseId: 'r1' }] });
  expect(await sync.modDevices()).toEqual([
    { deviceId: 'dev-1', deviceName: 'Mac', mods: [{ modId: 'mod-a', releaseId: 'r1' }], reportedAt: '2026-10-25T00:00:00.000Z' },
  ]);
  w.offline = true;
  expect(await sync.modDevices()).toEqual([]);
  w.offline = false;
  w.token = null;
  expect(await sync.modDevices()).toEqual([]);
});

it('tolerates a library response from before mods existed', async () => {
  const { w, sync, fetchImpl } = harness();
  fetchImpl.mockImplementation(async () => Response.json({ favorites: [], recent: [], pinnedGames: [] }));
  expect(await sync.libraryMods()).toEqual([]);
  expect(await sync.modDevices()).toEqual([]);
  expect(w.local).toEqual([]);
});

const installed: InstalledMod[] = [{ modId: 'they-hunger', releaseId: 'they-hunger-1.0' }];
const deviceCalls = (w: ReturnType<typeof harness>['w']) => w.calls.filter((c) => c.path.startsWith('/api/me/mod-devices/'));

it('reports this device once per burst of changes, with its id, name and installed releases', async () => {
  const { w, sync } = harness();
  const read = vi.fn(async () => installed);
  sync.reportDevice(read);
  sync.reportDevice(read);
  sync.reportDevice(read);
  expect(deviceCalls(w)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(deviceCalls(w)).toEqual([
    { method: 'PUT', path: '/api/me/mod-devices/8a1c4e2f-0000-4000-8000-000000000001', token: 'tokA', body: { deviceName: 'Steam Deck', mods: installed } },
  ]);
  expect(read).toHaveBeenCalledTimes(1);
});

it('reports nothing when signed out', async () => {
  const { w, sync } = harness({ token: null });
  sync.reportDevice(async () => installed);
  await vi.advanceTimersByTimeAsync(5000);
  expect(w.calls).toEqual([]);
});

it('a failed report is only logged, and the next trigger sends it', async () => {
  const { w, sync } = harness();
  w.offline = true;
  sync.reportDevice(async () => installed);
  await vi.advanceTimersByTimeAsync(1000);
  expect(w.warnings.length).toBe(1);
  w.offline = false;
  sync.reportDevice(async () => installed);
  await vi.advanceTimersByTimeAsync(1000);
  expect([...w.servers.userA.devices.values()]).toEqual([{ deviceName: 'Steam Deck', mods: installed }]);
});

it('a failure reading what is installed is logged and sends nothing', async () => {
  const { w, sync } = harness();
  sync.reportDevice(async () => { throw new Error('scan failed'); });
  await vi.advanceTimersByTimeAsync(1000);
  expect(deviceCalls(w)).toEqual([]);
  expect(w.warnings.length).toBe(1);
});

it('sign-out deletes this device with the still-valid session, and a report that was waiting never goes out', async () => {
  const { w, sync } = harness();
  w.servers.userA.devices.set('8a1c4e2f-0000-4000-8000-000000000001', { deviceName: 'Steam Deck', mods: installed });
  sync.reportDevice(async () => installed);
  await sync.forgetDevice();
  await vi.advanceTimersByTimeAsync(5000);
  expect(deviceCalls(w)).toEqual([
    { method: 'DELETE', path: '/api/me/mod-devices/8a1c4e2f-0000-4000-8000-000000000001', token: 'tokA', body: undefined },
  ]);
  expect(w.servers.userA.devices.size).toBe(0);
});

it('a report already reading when sign-out happens is not sent afterwards', async () => {
  const { w, sync } = harness();
  let release!: (v: InstalledMod[]) => void;
  sync.reportDevice(() => new Promise<InstalledMod[]>((r) => (release = r)));
  await vi.advanceTimersByTimeAsync(1000);
  await sync.forgetDevice();
  release(installed);
  await vi.advanceTimersByTimeAsync(0);
  expect(deviceCalls(w).map((c) => c.method)).toEqual(['DELETE']);
});

it('a failing or hanging sign-out delete never throws and never takes long', async () => {
  const { w, sync, fetchImpl } = harness();
  w.offline = true;
  await expect(sync.forgetDevice()).resolves.toBeUndefined();
  expect(w.warnings.length).toBe(1);
  fetchImpl.mockImplementation((_url: string, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))));
  const done = sync.forgetDevice();
  await vi.advanceTimersByTimeAsync(4000);
  await expect(done).resolves.toBeUndefined();
});

it('signing out with no session does nothing', async () => {
  const { w, sync } = harness({ token: null });
  await sync.forgetDevice();
  expect(w.calls).toEqual([]);
});

it('a report already on its way lands before the sign-out delete, so the delete is the last word', async () => {
  const { w, sync, fetchImpl } = harness();
  const order: string[] = [];
  let finishPut!: () => void;
  fetchImpl.mockImplementation(async (_url: string, init?: RequestInit) => {
    order.push(init?.method ?? 'GET');
    if (init?.method === 'PUT') await new Promise<void>((r) => (finishPut = r));
    return new Response(null, { status: 204 });
  });
  sync.reportDevice(async () => installed);
  await vi.advanceTimersByTimeAsync(1000);
  const done = sync.forgetDevice();
  await vi.advanceTimersByTimeAsync(0);
  expect(order).toEqual(['PUT']);
  finishPut();
  await done;
  expect(order).toEqual(['PUT', 'DELETE']);
  expect(w.warnings).toEqual([]);
});
