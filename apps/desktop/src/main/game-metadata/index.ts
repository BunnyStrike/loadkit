import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import {
  libraryIdentity,
  type GameLibraryEntry,
  type StoreGameMetadata,
} from "../../shared/types";
const systems = z.enum(["macos", "windows", "linux"]);
const metadataSchema = z.object({
  platforms: z.array(systems).optional(),
  cover: z.string().url().optional(),
  checkedAt: z.number(),
});
function imageUrl(value: unknown, store: "gog" | "steam"): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      return;
    const allowed =
      store === "gog"
        ? /^(images-\d+\.gog-statics\.com|images\.gog\.com)$/
        : /^(shared\.(akamai|fastly)\.steamstatic\.com|cdn\.(akamai|fastly)\.steamstatic\.com)$/;
    return allowed.test(url.hostname) ? url.href : undefined;
  } catch {
    return;
  }
}
export function parseGogMetadata(
  raw: unknown,
  id: string,
  now: number,
): StoreGameMetadata {
  const value = z
    .object({
      id: z.union([z.number(), z.string()]),
      downloads: z
        .object({ installers: z.array(z.object({ os: z.string() })) })
        .optional(),
      images: z.object({ background: z.string().optional() }).optional(),
    })
    .parse(raw);
  if (String(value.id) !== id) throw new Error("Wrong product");
  const mapping = {
    mac: "macos",
    osx: "macos",
    windows: "windows",
    linux: "linux",
  } as const;
  const platforms = value.downloads
    ? [
        ...new Set(
          value.downloads.installers.flatMap((item) =>
            Object.hasOwn(mapping, item.os)
              ? [mapping[item.os as keyof typeof mapping]]
              : [],
          ),
        ),
      ]
    : undefined;
  return {
    platforms,
    cover: imageUrl(value.images?.background, "gog"),
    checkedAt: now,
  };
}
export function parseSteamMetadata(
  raw: unknown,
  id: string,
  now: number,
): StoreGameMetadata {
  const result = z
    .record(
      z.string(),
      z.object({
        success: z.boolean(),
        data: z
          .object({
            platforms: z.object({
              windows: z.boolean(),
              mac: z.boolean(),
              linux: z.boolean(),
            }),
          })
          .optional(),
      }),
    )
    .parse(raw)[id];
  if (!result?.success || !result.data) throw new Error("No product data");
  const p = result.data.platforms;
  return {
    platforms: [
      ...(p.mac ? ["macos" as const] : []),
      ...(p.windows ? ["windows" as const] : []),
      ...(p.linux ? ["linux" as const] : []),
    ],
    checkedAt: now,
  };
}
/** GOG's cross-store artwork lookup is not evidence of current Epic platform support. */
export function parseEpicArtwork(
  raw: unknown,
  id: string,
  now: number,
): StoreGameMetadata {
  const value = z
    .object({
      external_id: z.string(),
      game: z.object({
        vertical_cover: z
          .object({ url_format: z.string() })
          .nullable()
          .optional(),
      }),
    })
    .parse(raw);
  if (value.external_id !== id) throw new Error("Wrong product");
  const url = value.game.vertical_cover?.url_format
    .replace("{formatter}", "")
    .replace("{ext}", "jpg");
  return { cover: imageUrl(url, "gog"), checkedAt: now };
}
/** Public store metadata only; never persist ownership or credentials here. */
export function createGameMetadata(
  file: string,
  fetcher: typeof fetch = fetch,
) {
  const cache = new Map<string, StoreGameMetadata>();
  const retryAfter = new Map<string, number>();
  let loaded = false;
  let pending: Promise<void> | undefined;
  async function load() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = await readFile(file, "utf8");
      if (raw.length > 8 * 1024 * 1024) return;
      const values = z.record(z.string(), metadataSchema).parse(JSON.parse(raw));
      for (const [key, value] of Object.entries(values)) {
        if (/^(gog|steam|epic):[A-Za-z0-9._-]+$/.test(key))
          cache.set(key, {
            ...value,
            cover: imageUrl(
              value.cover,
              key.startsWith("steam:") ? "steam" : "gog",
            ),
          });
      }
    } catch {
      /* absence or corrupt public metadata does not hide games */
    }
  }
  async function update(entries: GameLibraryEntry[]) {
    await load();
    const now = Date.now();
    // GOG first, so Mac candidates in the first supported managed store are resolved promptly.
    const all = entries
      .map(libraryIdentity)
      .filter(
        (i) =>
          (["gog", "steam"].includes(i.store) && /^\d+$/.test(i.appId)) ||
          (i.store === "epic" && /^[A-Za-z0-9._-]{1,200}$/.test(i.appId)),
      )
      .filter(
        (i) =>
          (cache.get(`${i.store}:${i.appId}`)?.checkedAt ?? 0) <
            now - 86400000 &&
          (retryAfter.get(`${i.store}:${i.appId}`) ?? 0) <= now,
      );
    const candidates = [...all.filter((i) => i.store === "gog").slice(0, 40)];
    const steam = all.filter((i) => i.store === "steam").slice(0, 20),
      epic = all.filter((i) => i.store === "epic").slice(0, 20);
    for (let index = 0; index < 20; index++) {
      if (steam[index]) candidates.push(steam[index]);
      if (epic[index]) candidates.push(epic[index]);
    }
    const signal = AbortSignal.timeout(5000);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (cursor < candidates.length && !signal.aborted) {
          const i = candidates[cursor++],
            key = `${i.store}:${i.appId}`;
          try {
            const url =
              i.store === "gog"
                ? `https://api.gog.com/products/${i.appId}?expand=downloads`
                : i.store === "steam"
                  ? `https://store.steampowered.com/api/appdetails?appids=${i.appId}&filters=platforms`
                  : `https://gamesdb.gog.com/platforms/epic/external_releases/${encodeURIComponent(i.appId)}`;
            const response = await fetcher(url, { signal, redirect: "error" });
            if (!response.ok) throw new Error();
            const reader = response.body?.getReader();
            if (!reader) throw new Error();
            const chunks: Uint8Array[] = [];
            let bytes = 0;
            try {
              while (true) {
                const part = await reader.read();
                if (part.done) break;
                bytes += part.value.length;
                if (bytes > 2 * 1024 * 1024) throw new Error();
                chunks.push(part.value);
              }
            } finally {
              await reader.cancel().catch(() => {});
            }
            const raw: unknown = JSON.parse(
              Buffer.concat(chunks).toString("utf8"),
            );
            cache.set(
              key,
              i.store === "gog"
                ? parseGogMetadata(raw, i.appId, now)
                : i.store === "steam"
                  ? parseSteamMetadata(raw, i.appId, now)
                  : parseEpicArtwork(raw, i.appId, now),
            );
            retryAfter.delete(key);
          } catch {
            retryAfter.set(key, now + 60000);
          }
        }
      }),
    );
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        `${file}.tmp`,
        JSON.stringify(Object.fromEntries(cache)),
        { mode: 0o600 },
      );
      await rename(`${file}.tmp`, file);
    } catch {
      /* memory cache still works */
    }
  }
  return {
    async enrich(entries: GameLibraryEntry[]): Promise<GameLibraryEntry[]> {
      if (!pending)
        pending = update(entries).finally(() => {
          pending = undefined;
        });
      await pending;
      return entries.map((entry) => {
        const i = libraryIdentity(entry),
          saved = cache.get(`${i.store}:${i.appId}`);
        const cover =
          i.store === "steam" && /^\d+$/.test(i.appId)
            ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${i.appId}/library_600x900.jpg`
            : saved?.cover;
        const supported =
          (["gog", "steam"].includes(i.store) && /^\d+$/.test(i.appId)) ||
          (i.store === "epic" && /^[A-Za-z0-9._-]{1,200}$/.test(i.appId));
        const loading =
          supported &&
          (saved?.checkedAt ?? 0) < Date.now() - 86400000 &&
          !retryAfter.has(`${i.store}:${i.appId}`);
        return { ...entry, storeMetadata: { ...saved, cover, loading } };
      });
    },
  };
}
