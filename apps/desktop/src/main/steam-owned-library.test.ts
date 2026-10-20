import { describe, expect, it, vi } from "vitest";
import {
  createSteamAccountService,
  parseSteamLibraryState,
  type SteamOwnedCache,
} from "./steam-owned-library";
import type { SteamLibraryState } from "../shared/steam";
const STATE: SteamLibraryState = {
  configured: true,
  connection: {
    steamId: "76561198000000000",
    generation: "g1",
    lastSyncedAt: "2026-09-10T12:00:00.000Z",
    status: "ready",
  },
  games: [{ appId: "620", name: "Portal 2" }],
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
function setup(syncEnabled?: () => Promise<boolean>) {
  let token: string | null = "token-A";
  let userId = "A";
  let cache: SteamOwnedCache | null = null;
  const fetchImpl = vi.fn().mockImplementation(async () => response(STATE));
  const openExternal = vi.fn().mockResolvedValue(undefined);
  const svc = createSteamAccountService({
    syncEnabled,
    getToken: () => token,
    getSession: async () =>
      token ? { userId, email: "test@example.test" } : null,
    readCache: () => cache,
    writeCache: (c) => {
      cache = c;
    },
    clearCache: () => {
      cache = null;
    },
    fetchImpl,
    openExternal,
    steamInstalled: () => true,
    base: "https://api.test",
  });
  return {
    svc,
    fetchImpl,
    openExternal,
    cache: () => cache,
    change: (t: string | null, u = "A") => {
      token = t;
      userId = u;
    },
  };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
describe("Steam owned library client", () => {
  it("accepts the full Steam public individual account ID range", () => {
    for (const steamId of ["76561197960265729", "76561202255233023"]) {
      expect(
        parseSteamLibraryState({
          ...STATE,
          connection: { ...STATE.connection!, steamId },
        }).connection?.steamId,
      ).toBe(steamId);
    }
    for (const steamId of ["76561197960265728", "76561202255233024"]) {
      expect(() =>
        parseSteamLibraryState({
          ...STATE,
          connection: { ...STATE.connection!, steamId },
        }),
      ).toThrow();
    }
  });
  it("preserves the server cached label after a failed provider refresh", async () => {
    const s = setup();
    s.fetchImpl.mockResolvedValue(
      response({
        ...STATE,
        source: "cache",
        connection: { ...STATE.connection!, status: "error" },
      }),
    );
    expect((await s.svc.getLibrary()).source).toBe("cache");
  });
  it("does not overwrite a newer remote connection with an older read", async () => {
    const s = setup();
    const old = deferred<Response>(),
      fresh = deferred<Response>();
    s.fetchImpl
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise);
    const first = s.svc.getLibrary();
    await vi.waitFor(() => expect(s.fetchImpl).toHaveBeenCalledTimes(1));
    const second = s.svc.getLibrary();
    await vi.waitFor(() => expect(s.fetchImpl).toHaveBeenCalledTimes(2));
    fresh.resolve(
      response({
        ...STATE,
        connection: { ...STATE.connection!, generation: "g2" },
        games: [{ appId: "10", name: "New game" }],
      }),
    );
    expect((await second).connection?.generation).toBe("g2");
    old.resolve(response(STATE));
    expect((await first).games).not.toEqual(STATE.games);
    expect(s.cache()?.state.connection?.generation).toBe("g2");
  });
  it("clears the saved library when session verification removes an expired token", async () => {
    let token: string | null = "token";
    let cache: SteamOwnedCache | null = null;
    let invalid = false;
    const svc = createSteamAccountService({
      getToken: () => token,
      getSession: async () => {
        if (invalid) {
          token = null;
          return null;
        }
        return { userId: "A" };
      },
      readCache: () => cache,
      writeCache: (c) => {
        cache = c;
      },
      clearCache: () => {
        cache = null;
      },
      fetchImpl: vi.fn().mockImplementation(async () => response(STATE)),
      openExternal: vi.fn(),
      steamInstalled: () => true,
      base: "https://api.test",
    });
    await svc.getLibrary();
    expect(cache).not.toBeNull();
    invalid = true;
    expect((await svc.getLibrary()).games).toEqual([]);
    expect(cache).toBeNull();
  });
  it("reads owned games with bearer authentication and caches only the validated result", async () => {
    const s = setup();
    expect((await s.svc.getLibrary()).games).toEqual(STATE.games);
    expect(s.fetchImpl).toHaveBeenCalledWith(
      "https://api.test/api/me/steam",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer token-A" }),
      }),
    );
    expect(s.cache()?.userId).toBe("A");
    expect(JSON.stringify(s.cache())).not.toContain("token-A");
  });
  it("returns only the same account cache on network failure and labels it cached", async () => {
    const s = setup();
    await s.svc.getLibrary();
    s.fetchImpl.mockRejectedValue(new Error("offline"));
    expect((await s.svc.getLibrary()).source).toBe("cache");
    s.change("token-B", "B");
    expect((await s.svc.getLibrary()).games).toEqual([]);
  });
  it("clears ownership on a 401 and does not disguise it as cached success", async () => {
    const s = setup();
    await s.svc.getLibrary();
    s.fetchImpl.mockResolvedValue(response({}, 401));
    expect((await s.svc.getLibrary()).games).toEqual([]);
    expect(s.cache()).toBeNull();
  });
  it("rejects malformed identity/games rather than overwriting the last good result", async () => {
    const s = setup();
    await s.svc.getLibrary();
    s.fetchImpl.mockResolvedValue(
      response({ ...STATE, games: [{ appId: "../bad", name: "bad" }] }),
    );
    expect((await s.svc.getLibrary()).source).toBe("cache");
    expect(s.cache()?.state.games).toEqual(STATE.games);
    expect(() =>
      parseSteamLibraryState({ ...STATE, connection: null }),
    ).toThrow();
  });
  it("does not return or persist an old account response after sign-out", async () => {
    const s = setup();
    const d = deferred<Response>();
    s.fetchImpl.mockReturnValue(d.promise);
    const p = s.svc.getLibrary();
    await vi.waitFor(() => expect(s.fetchImpl).toHaveBeenCalled());
    s.change(null);
    s.svc.clear();
    d.resolve(response(STATE));
    expect((await p).games).toEqual([]);
    expect(s.cache()).toBeNull();
  });
  it("disconnect invalidates an in-flight read before the server answers", async () => {
    const s = setup();
    await s.svc.getLibrary();
    const d = deferred<Response>();
    s.fetchImpl
      .mockReturnValueOnce(d.promise)
      .mockResolvedValueOnce(response({ ok: true }));
    const p = s.svc.getLibrary();
    await vi.waitFor(() => expect(s.fetchImpl).toHaveBeenCalledTimes(2));
    await s.svc.disconnect();
    d.resolve(response(STATE));
    expect((await p).games).toEqual([]);
    expect(s.cache()).toBeNull();
  });
  it("does not let a pending refresh repopulate ownership after disconnect", async () => {
    const s = setup();
    const d = deferred<Response>();
    s.fetchImpl
      .mockReturnValueOnce(d.promise)
      .mockResolvedValueOnce(response({ ok: true }));
    const p = s.svc.refresh();
    await vi.waitFor(() => expect(s.fetchImpl).toHaveBeenCalledTimes(1));
    await s.svc.disconnect();
    d.resolve(response(STATE));
    await expect(p).rejects.toThrow();
    expect(s.cache()).toBeNull();
  });
  it("opens only a validated link URL from this API origin, never an arbitrary response URL", async () => {
    const s = setup();
    s.fetchImpl.mockResolvedValue(
      response({
        id: "attempt",
        url: "https://evil.test/steam/connect/attempt?cap=x",
        expiresAt: "2099-01-01T00:00:00Z",
      }),
    );
    await expect(s.svc.startLink(true)).rejects.toThrow();
    expect(s.openExternal).not.toHaveBeenCalled();
  });
  it("leaves the link URL for QR presentation when browser opening was not requested", async () => {
    const s = setup();
    const start = {
      id: "attempt",
      url: "https://api.test/steam/connect/attempt?cap=abcdefghijklmnopqrstuvwx",
      expiresAt: "2099-01-01T00:00:00Z",
    };
    s.fetchImpl.mockResolvedValue(response(start));
    expect(await s.svc.startLink(false)).toEqual(start);
    expect(s.openExternal).not.toHaveBeenCalled();
  });
  it("validates install IDs and verifies ownership before opening Steam", async () => {
    const s = setup();
    expect((await s.svc.install("../other")).ok).toBe(false);
    expect(s.fetchImpl).not.toHaveBeenCalled();
    expect((await s.svc.install("99")).ok).toBe(false);
    expect(s.openExternal).not.toHaveBeenCalled();
    expect((await s.svc.install("620")).ok).toBe(true);
    expect(s.openExternal).toHaveBeenCalledWith("steam://install/620");
  });
  it("does not expose provider response text or URLs in errors", async () => {
    const s = setup();
    s.fetchImpl.mockResolvedValue(
      response(
        {
          error: "https://provider.test/?key=secret",
          message: "raw private text",
        },
        500,
      ),
    );
    await expect(s.svc.refresh()).rejects.toThrow("Steam");
    try {
      await s.svc.refresh();
    } catch (e) {
      expect(String(e)).not.toContain("secret");
      expect(String(e)).not.toContain("private text");
    }
  });
});

it('refreshes stale Steam libraries when on and preserves them without refresh when off', async () => {
  const paused = setup(async () => false);
  expect((await paused.svc.getLibrary()).games).toEqual(STATE.games);
  await paused.svc.refresh();
  expect(paused.fetchImpl.mock.calls.every(([url]) => !String(url).endsWith('/refresh'))).toBe(true);
  const enabled = setup(async () => true);
  await enabled.svc.getLibrary();
  expect(enabled.fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/refresh'))).toBe(true);
  await enabled.svc.getLibrary();
  expect(enabled.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/refresh'))).toHaveLength(1);
});
describe("parseSteamLibraryState play history", () => {
  it("carries Steam's playtime and last-played time through", () => {
    const game = { appId: "620", name: "Portal 2", playtimeMinutes: 734, lastPlayedAt: "2025-10-09T08:53:20.000Z" };
    expect(parseSteamLibraryState({ ...STATE, games: [game] }).games).toEqual([game]);
  });
  it("drops malformed play history without rejecting the library", () => {
    const parsed = parseSteamLibraryState({
      ...STATE,
      games: [{ appId: "620", name: "Portal 2", playtimeMinutes: -1, lastPlayedAt: "not a date" }],
    });
    expect(parsed.games).toEqual([{ appId: "620", name: "Portal 2" }]);
  });
});
