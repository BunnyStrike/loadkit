// Shared opt-in Node/Electron read-only catalog cache.
import { mkdir, readFile, rename, rm, open, stat } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import {
  canonical,
  digest,
  fromBase64url,
  signedManifestSchema,
  MAX_SNAPSHOT_BYTES,
} from "./catalog-format";
import { validateSqlite } from "./sqlite-format";
const require = createRequire(import.meta.url);
// Vite 5 predates this builtin; leave the native module to Node/Electron at runtime.
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
let sql: ReturnType<typeof initSqlJs> | undefined;
function sqlite() {
  return sql ??= initSqlJs({ locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm") });
}
export interface CacheOptions {
  directory: string;
  origin: string;
  keys: Record<string, JsonWebKey>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}
async function bounded(response: Response, limit: number) {
  if (!response.ok || !response.body)
    throw new Error("Catalog download unavailable");
  const claimed = response.headers.get("content-length");
  if (claimed && Number(claimed) > limit) throw new Error("Download too large");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new Error("Download too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
export class CatalogCache {
  constructor(private options: CacheOptions) {
    const url = new URL(options.origin);
    if (url.protocol !== "https:" || url.origin !== options.origin)
      throw new Error("HTTPS catalog origin required");
  }
  private async authenticate(value: unknown, fresh: boolean) {
    const signed = signedManifestSchema.parse(value);
    const jwk = this.options.keys[signed.keyId];
    if (!jwk) throw new Error("Unknown catalog signing key");
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "Ed25519",
        key,
        fromBase64url(signed.signature),
        new TextEncoder().encode(canonical(signed.payload)),
      ))
    )
      throw new Error("Invalid catalog signature");
    const now = (this.options.now ?? Date.now)();
    if (
      fresh &&
      (signed.payload.issuedAt > now + 300000 ||
        signed.payload.expiresAt <= now)
    )
      throw new Error("Catalog policy expired or from the future");
    return signed;
  }
  async current() {
    let text: string;
    try {
      const path = join(this.options.directory, "current.json");
      if ((await stat(path)).size > 2 * 1024 * 1024)
        throw new Error("Local manifest too large");
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const signed = await this.authenticate(JSON.parse(text), false);
    if (
      (
        await stat(
          join(
            this.options.directory,
            `${signed.payload.snapshot.sha256}.sqlite`,
          ),
        )
      ).size > MAX_SNAPSHOT_BYTES
    )
      throw new Error("Local snapshot too large");
    const bytes = new Uint8Array(
      await readFile(
        join(
          this.options.directory,
          `${signed.payload.snapshot.sha256}.sqlite`,
        ),
      ),
    );
    if (
      bytes.length !== signed.payload.snapshot.size ||
      (await digest(bytes)) !== signed.payload.snapshot.sha256
    )
      throw new Error("Local catalog corrupted");
    const catalog = validateSqlite(await sqlite(), bytes, signed.payload.version);
    const revoked = new Set(signed.payload.policy.revokedRecipeIds);
    for (const game of catalog.games)
      game.recipes = game.recipes.filter((r) => !revoked.has(r.id));
    return {
      signed,
      catalog,
      path: join(
        this.options.directory,
        `${signed.payload.snapshot.sha256}.sqlite`,
      ),
      policyFresh:
        signed.payload.expiresAt > (this.options.now ?? Date.now)() &&
        signed.payload.issuedAt <= (this.options.now ?? Date.now)() + 300000,
      automaticApply: false as const,
    };
  }
  async refresh(abort?: AbortSignal) {
    abort?.throwIfAborted();
    await mkdir(this.options.directory, { recursive: true });
    const lock = new DatabaseSync(
      join(this.options.directory, "refresh-lock.sqlite"),
    );
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      lock.close();
      throw error;
    }
    // SQLite owns an OS lock: process death releases it without deleting another writer's lock.
    let temp: string | undefined;
    try {
      const previous = await this.current();
      const request = this.options.fetch ?? fetch;
      const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 15000);
      const signal = abort ? AbortSignal.any([timeout, abort]) : timeout;
      const previousEtag = previous
        ? `"${await digest(new TextEncoder().encode(canonical(previous.signed)))}"`
        : undefined;
      const response = await request(
        `${this.options.origin}/v1/catalog/manifest`,
        {
          redirect: "error",
          cache: "no-store",
          signal,
          headers: previousEtag ? { "If-None-Match": previousEtag } : undefined,
        },
      );
      if (response.status === 304) {
        if (!previous) throw new Error("Unexpected not-modified response");
        await this.authenticate(previous.signed, true);
        return previous;
      }
      const manifestBytes = await bounded(response, 2 * 1024 * 1024);
      const signed = await this.authenticate(
        JSON.parse(new TextDecoder().decode(manifestBytes)),
        true,
      );
      if (previous) {
        const old = previous.signed.payload,
          next = signed.payload;
        if (
          next.version < old.version ||
          next.policy.generation < old.policy.generation ||
          next.issuedAt < old.issuedAt ||
          (next.version === old.version &&
            next.snapshot.sha256 !== old.snapshot.sha256)
        )
          throw new Error("Catalog rollback or equivocation");
      }
      const bytes =
        previous?.signed.payload.snapshot.sha256 ===
        signed.payload.snapshot.sha256
          ? new Uint8Array(await readFile(previous.path))
          : await bounded(
              await request(
                `${this.options.origin}${signed.payload.snapshot.path}`,
                { redirect: "error", signal },
              ),
              MAX_SNAPSHOT_BYTES,
            );
      if (
        bytes.length !== signed.payload.snapshot.size ||
        (await digest(bytes)) !== signed.payload.snapshot.sha256
      )
        throw new Error("Catalog size/hash mismatch");
      validateSqlite(await sqlite(), bytes, signed.payload.version);
      signal.throwIfAborted();
      const destination = join(
        this.options.directory,
        `${signed.payload.snapshot.sha256}.sqlite`,
      );
      temp = join(this.options.directory, `.snapshot-${crypto.randomUUID()}`);
      await durableWrite(temp, bytes);
      await rename(temp, destination);
      temp = undefined;
      temp = join(this.options.directory, `.manifest-${crypto.randomUUID()}`);
      await durableWrite(temp, canonical(signed));
      signal.throwIfAborted();
      await rename(temp, join(this.options.directory, "current.json"));
      temp = undefined;
      // Directory fsync makes the atomic pointer rename durable before reporting success.
      // Windows does not expose POSIX directory fsync through Node. File fsync and
      // same-directory atomic rename remain; power-loss acceptance is platform-specific.
      const directory = process.platform === "win32" ? null : await open(this.options.directory, "r");
      try {
        await directory?.sync();
      } finally {
        await directory?.close();
      }
      return await this.current();
    } finally {
      try {
        if (temp) await rm(temp, { force: true });
      } finally {
        try {
          lock.exec("ROLLBACK");
        } finally {
          lock.close();
        }
      }
    }
  }
}
async function durableWrite(path: string, content: Uint8Array | string) {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
