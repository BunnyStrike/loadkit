import { createHash } from "node:crypto";
import type {
  SteamAccountApi,
  SteamLibraryState,
  SteamLinkStart,
  SteamLinkStatus,
} from "../shared/steam";

export interface SteamOwnedCache {
  userId: string;
  tokenHash: string;
  state: SteamLibraryState;
}
interface Dependencies {
  getToken(): string | null;
  getSession(): Promise<{ userId: string } | null>;
  readCache(): SteamOwnedCache | null;
  writeCache(cache: SteamOwnedCache): void;
  clearCache(): void;
  openExternal(url: string): Promise<unknown>;
  steamInstalled(): boolean;
  fetchImpl?: typeof fetch;
  base?: string;
  syncEnabled?: () => Promise<boolean>;
}
const appIdValid = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[1-9]\d{0,9}$/.test(id) &&
  Number(id) <= 4294967295;
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error("Invalid Steam response.");
  return v as Record<string, unknown>;
};
const validDate = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));
const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const steamIdValid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{17}$/.test(v) &&
  BigInt(v) >= 76561197960265729n &&
  BigInt(v) <= 76561202255233023n;
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const unavailable = (): SteamLibraryState => ({
  configured: false,
  connection: null,
  games: [],
  source: "unavailable",
});

export function parseSteamLibraryState(value: unknown): SteamLibraryState {
  const v = object(value);
  if (
    typeof v.configured !== "boolean" ||
    !Array.isArray(v.games) ||
    v.games.length > 100000
  )
    throw new Error("Invalid Steam library.");
  let connection: SteamLibraryState["connection"] = null;
  if (v.connection !== null) {
    const c = object(v.connection);
    if (
      !steamIdValid(c.steamId) ||
      !validId(c.generation) ||
      (c.lastSyncedAt !== null && !validDate(c.lastSyncedAt)) ||
      !["never", "ready", "unavailable", "error"].includes(String(c.status))
    )
      throw new Error("Invalid Steam connection.");
    connection = {
      steamId: c.steamId,
      generation: c.generation,
      lastSyncedAt: c.lastSyncedAt as string | null,
      status: c.status as NonNullable<
        SteamLibraryState["connection"]
      >["status"],
    };
  }
  const seen = new Set<string>();
  const games = v.games.map((raw: unknown) => {
    const g = object(raw);
    if (
      !appIdValid(g.appId) ||
      typeof g.name !== "string" ||
      !g.name.trim() ||
      g.name.length > 512 ||
      seen.has(g.appId)
    )
      throw new Error("Invalid Steam game.");
    seen.add(g.appId);
    return {
      appId: g.appId,
      name: g.name,
      // Play history only feeds Home's shelves: a bad value is dropped, never fatal.
      ...(Number.isSafeInteger(g.playtimeMinutes) && (g.playtimeMinutes as number) > 0
        ? { playtimeMinutes: g.playtimeMinutes as number }
        : {}),
      ...(validDate(g.lastPlayedAt) ? { lastPlayedAt: g.lastPlayedAt } : {}),
    };
  });
  if (!connection && games.length)
    throw new Error("Steam games have no connection.");
  // Provider text is deliberately not forwarded. These messages describe known states only.
  const message =
    connection?.status === "unavailable"
      ? "Steam could not share your games. Check that your Steam game details are public."
      : connection?.status === "error"
        ? "Steam could not refresh your games. Try again later."
        : undefined;
  const source =
    v.source === "cache" || v.source === "unavailable" || v.source === "live"
      ? v.source
      : undefined;
  return {
    configured: v.configured,
    connection,
    games,
    ...(source ? { source } : {}),
    ...(message ? { message } : {}),
  };
}

class SteamError extends Error {
  constructor(public status = 0) {
    super(
      status === 401
        ? "Sign in to Loadkit again to connect Steam."
        : status === 409
          ? "Your Steam connection changed. Check your account and try again."
          : "Steam could not complete this request. Please try again.",
    );
  }
}

export function createSteamAccountService(
  deps: Dependencies,
): SteamAccountApi & { clear(): void; getEpoch(): number } {
  const base = (
    deps.base ??
    process.env.LOADKIT_API_BASE ??
    "https://api.getloadkit.com"
  ).replace(/\/$/, "");
  const doFetch = deps.fetchImpl ?? fetch;
  let epoch = 0;
  let readSequence = 0;
  let mutations = 0;
  function clear() {
    epoch++;
    deps.clearCache();
  }
  function cacheFor(token: string, userId?: string): SteamOwnedCache | null {
    try {
      const c = deps.readCache();
      if (
        !c ||
        c.tokenHash !== hash(token) ||
        typeof c.userId !== "string" ||
        !c.userId ||
        (userId && c.userId !== userId)
      )
        return null;
      return {
        userId: c.userId,
        tokenHash: c.tokenHash,
        state: parseSteamLibraryState(c.state),
      };
    } catch {
      return null;
    }
  }
  async function context() {
    const token = deps.getToken();
    const revision = epoch;
    if (!token) {
      deps.clearCache();
      throw new SteamError(401);
    }
    const session = await deps.getSession();
    if (!deps.getToken() && epoch === revision) clear();
    if (deps.getToken() !== token || epoch !== revision)
      throw new SteamError(401);
    const userId = session?.userId ?? cacheFor(token)?.userId;
    if (!userId) throw new SteamError(401);
    return { token, userId, revision };
  }
  type Context = Awaited<ReturnType<typeof context>>;
  const current = (c: Context) =>
    deps.getToken() === c.token && epoch === c.revision;
  async function request(
    c: Context,
    path: string,
    method = "GET",
    body?: unknown,
  ) {
    const res = await doFetch(`${base}/api/me/steam${path}`, {
      method,
      headers: {
        authorization: `Bearer ${c.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!current(c)) throw new SteamError();
    if (!res.ok) {
      if (res.status === 401) clear();
      throw new SteamError(res.status);
    }
    // Bound the response before parsing, including servers without Content-Length.
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 10 * 1024 * 1024) {
          await reader.cancel();
          throw new SteamError();
        }
        chunks.push(next.value);
      }
    } finally {
      reader.releaseLock();
    }
    if (!current(c)) throw new SteamError();
    return size
      ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown)
      : null;
  }
  function save(c: Context, raw: unknown) {
    if (!current(c)) throw new SteamError();
    const state = parseSteamLibraryState(raw);
    deps.writeCache({ userId: c.userId, tokenHash: hash(c.token), state });
    return { ...state, source: state.source ?? ("live" as const) };
  }
  async function mutation<T>(fn: (c: Context) => Promise<T>): Promise<T> {
    epoch++;
    mutations++;
    try {
      return await fn(await context());
    } catch (e) {
      throw e instanceof SteamError ? e : new SteamError();
    } finally {
      mutations--;
    }
  }
  function parseLink(raw: unknown): SteamLinkStatus {
    const v = object(raw);
    if (
      !validId(v.id) ||
      !validDate(v.expiresAt) ||
      !["pending", "verified", "expired", "cancelled"].includes(
        String(v.status),
      ) ||
      (v.steamId !== undefined && !steamIdValid(v.steamId)) ||
      (v.status === "verified" && !steamIdValid(v.steamId))
    )
      throw new SteamError();
    return {
      id: v.id,
      status: v.status as SteamLinkStatus["status"],
      expiresAt: v.expiresAt,
      ...(v.steamId === undefined ? {} : { steamId: v.steamId as string }),
    };
  }
  function requireId(id: string) {
    if (!validId(id)) throw new SteamError();
  }
  let lastAutoAttempt = 0;
  const api: SteamAccountApi & { clear(): void; getEpoch(): number } = {
    clear,
    getEpoch: () => epoch,
    async getLibrary() {
      const read = ++readSequence;
      let c: Context | undefined;
      try {
        c = await context();
        if (mutations) return unavailable();
        const state = await request(c, "");
        if (read !== readSequence) throw new SteamError();
        const saved = save(c, state);
        if (deps.syncEnabled && saved.configured && saved.connection &&
          Date.now() - lastAutoAttempt >= 60000 &&
          Date.now() - Date.parse(saved.connection.lastSyncedAt ?? '1970-01-01') >= 15 * 60000 && await deps.syncEnabled()) {
          if (!current(c) || read !== readSequence) throw new SteamError();
          lastAutoAttempt = Date.now();
          try {
            const refreshed = await request(c, "/refresh", "POST");
            if (read !== readSequence) throw new SteamError();
            return save(c, refreshed);
          } catch { /* Preserve the saved snapshot after a provider outage or server cooldown. */ }
        }
        if (!current(c) || read !== readSequence) throw new SteamError();
        return saved;
      } catch (e) {
        if (c && current(c) && !(e instanceof SteamError && e.status === 401)) {
          const cached = cacheFor(c.token, c.userId);
          if (cached)
            return {
              ...cached.state,
              source: "cache",
              message:
                "You are viewing saved Steam games. Refresh when you are back online.",
            };
        }
        return unavailable();
      }
    },
    startLink: (openBrowser) =>
      mutation(async (c) => {
        if (typeof openBrowser !== "boolean") throw new SteamError();
        const v = object(await request(c, "/link", "POST"));
        if (
          !validId(v.id) ||
          !validDate(v.expiresAt) ||
          typeof v.url !== "string"
        )
          throw new SteamError();
        const url = new URL(v.url);
        const origin = new URL(base);
        if (
          url.origin !== origin.origin ||
          (url.protocol !== "https:" &&
            !(
              url.protocol === "http:" &&
              ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
            )) ||
          url.username ||
          url.password ||
          url.hash ||
          url.pathname !== `/steam/connect/${v.id}` ||
          [...url.searchParams.keys()].join(",") !== "cap" ||
          !/^[A-Za-z0-9_-]{24,256}$/.test(url.searchParams.get("cap") ?? "")
        )
          throw new SteamError();
        const result: SteamLinkStart = {
          id: v.id,
          url: v.url,
          expiresAt: v.expiresAt,
        };
        if (openBrowser) await deps.openExternal(result.url);
        if (!current(c)) throw new SteamError();
        return result;
      }),
    async getLink(id) {
      try {
        requireId(id);
        const c = await context();
        const result = parseLink(await request(c, `/link/${id}`));
        if (result.id !== id) throw new SteamError();
        return result;
      } catch (e) {
        throw e instanceof SteamError ? e : new SteamError();
      }
    },
    confirmLink: (id, replace) =>
      mutation(async (c) => {
        requireId(id);
        if (typeof replace !== "boolean") throw new SteamError();
        return save(
          c,
          await request(c, `/link/${id}/confirm`, "POST", { replace }),
        );
      }),
    cancelLink: (id) =>
      mutation(async (c) => {
        requireId(id);
        await request(c, `/link/${id}`, "DELETE");
      }),
    refresh: () =>
      mutation(async (c) => {
        if (deps.syncEnabled && !(await deps.syncEnabled())) return save(c, await request(c, ""));
        return save(c, await request(c, "/refresh", "POST"));
      }),
    disconnect() {
      clear();
      return mutation(async (c) => {
        await request(c, "", "DELETE");
      });
    },
    async install(appId) {
      if (!appIdValid(appId))
        return { ok: false, reason: "Invalid Steam game." };
      if (!deps.steamInstalled())
        return { ok: false, reason: "Install Steam on this machine first." };
      const revision = epoch;
      const token = deps.getToken();
      const library = await api.getLibrary();
      if (
        revision !== epoch ||
        token !== deps.getToken() ||
        !library.games.some((g) => g.appId === appId)
      )
        return {
          ok: false,
          reason: "Refresh your Steam library before installing this game.",
        };
      try {
        await deps.openExternal(`steam://install/${appId}`);
        return { ok: true };
      } catch {
        return {
          ok: false,
          reason: "Steam could not open. Start Steam and try again.",
        };
      }
    },
  };
  return api;
}
