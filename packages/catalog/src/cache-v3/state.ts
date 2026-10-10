import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as fs from "node:fs";
import { z } from "zod";
import { canonicalBytesV3, parseJsonV3, parseManifestV3, manifestV3Schema, type ManifestV3 } from "../protocol-v3";
import { cacheStateV3Schema, CACHE_STATE_MAX_BYTES_V3 } from "./evidence";
import { CacheFailureV3, cacheIdentityV3, cacheIdentityV3Schema, cacheNamespaceV3, validateCacheTrustV3, type CacheTrustV3 } from "./trust";
import { createEmptyCacheStateV3, evaluateCacheStateV3, proposeCacheTransitionV3, type EvaluatedCacheStateV3 } from "./transition";
import { CacheFilesV3, CacheStorageFailureV3, isMissing, localRoot, sameFile, unavailable, withStorageHandleV3 } from "./files";
import { byteIdentityV3, readOwnedSnapshotV3, storeOwnedSnapshotV3, SNAPSHOT_MAX } from "./snapshots";
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
type DB = InstanceType<typeof DatabaseSync>;
export const STATE_DB_MAX = 256 * 1024 * 1024, STATE_JOURNAL_MAX = 258 * 1024 * 1024;
const MARKER_MAX = 131072, APP_ID = 0x4c4b4333;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const markerSchema = z.object({ format: z.literal(1), creationId: z.string().uuid(), identity: cacheIdentityV3Schema,
  legacyPredecessor: z.object({ version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), snapshotSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() }).strict() }).strict();
export const STATE_SCHEMA_V3 = `CREATE TABLE cache_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  marker BLOB NOT NULL CHECK(length(marker) BETWEEN 1 AND 131072),
  state BLOB NOT NULL CHECK(length(state) BETWEEN 1 AND 100663296),
  snapshot_name TEXT CHECK(snapshot_name IS NULL OR octet_length(snapshot_name)=108)
) STRICT`;
const snapshotName = /^[a-f0-9]{64}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.sqlite$/;
export interface SnapshotValidationV3 { schemaVersion: 2; version: number; catalogSha256: string; snapshotSha256: string; size: number; }
export type ValidateSnapshotV3 = (bytes: Uint8Array, manifest: ManifestV3) => Promise<SnapshotValidationV3>;
interface Options { rootDirectory: string; trust: CacheTrustV3; now: () => number; validateSnapshot: ValidateSnapshotV3; }
interface Location { namespace: string; dbPath: string; markerPath: string; }
function scalar(db: DB, pragma: string): unknown { return Object.values(db.prepare(`PRAGMA ${pragma}`).get()!)[0]; }
function storageError(error: unknown): never {
  if (error instanceof CacheStorageFailureV3 || error instanceof CacheFailureV3) throw error;
  if (error instanceof Error && error.name === "AbortError") throw error;
  const native = error as { code?: string; errcode?: number } | null;
  const sqlite = typeof native?.errcode === "number" ? native.errcode & 255 : undefined;
  const reason = sqlite === 5 || sqlite === 6 ? "busy"
    : native?.code === "ENOSPC" || native?.code === "EDQUOT" || sqlite === 13 ? "capacity"
    : ["EIO", "EACCES", "EPERM", "EMFILE", "ENFILE", "EROFS"].includes(native?.code ?? "") || sqlite === 10 || sqlite === 14 ? "io" : "state";
  throw new CacheStorageFailureV3(reason, "Catalog storage operation unavailable", { cause: error });
}
async function storageBoundary<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try { return await work(); } catch (error) {
    if (signal?.aborted && error === signal.reason) throw error;
    return storageError(error);
  }
}
/** Cleanup cannot replace the operation's original failure or imply COMMIT did not happen. */
async function usingDatabase<T>(db: DB, work: () => Promise<T>): Promise<T> {
  let failed = false;
  try { return await work(); }
  catch (error) {
    failed = true;
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch { /* original failure wins; close follows */ }
    throw error;
  } finally {
    try { db.close(); } catch (error) {
      if (!failed) throw new CacheStorageFailureV3("io", "Catalog connection cleanup unavailable; outcome requires reread", { cause: error });
    }
  }
}
export class CatalogStateStoreV3 {
  private readonly trust: CacheTrustV3;
  private readonly files: CacheFilesV3;
  private readonly clock: () => number;
  private readonly validator: ValidateSnapshotV3;
  constructor(options: Options) {
    this.trust = validateCacheTrustV3(options.trust);
    try { this.files = new CacheFilesV3(localRoot(options.rootDirectory)); } catch (error) { storageError(error); }
    if (typeof options.now !== "function" || typeof options.validateSnapshot !== "function") throw unavailable("Clock and full snapshot validator required");
    this.clock = options.now; this.validator = options.validateSnapshot;
  }
  private async location(): Promise<Location> {
    const namespace = join(this.files.root, "loadkit", "public-catalog-v3", await cacheNamespaceV3(this.trust));
    return { namespace, dbPath: join(namespace, "state.sqlite"), markerPath: join(namespace, "created.json") };
  }
  async initialize(): Promise<void> { return storageBoundary(() => this.initializeStorage()); }
  private async initializeStorage(): Promise<void> {
    const loc = await this.location();
    this.files.ensureParent(join(this.files.root, "loadkit")); this.files.ensureParent(join(this.files.root, "loadkit", "public-catalog-v3"));
    try { this.files.createDirectory(loc.namespace); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      try { await this.readState(); return; }
      catch (error) {
        if (!(error instanceof CacheStorageFailureV3) || error.reason !== "state") throw error;
        throw new CacheStorageFailureV3("initialization", "Existing catalog namespace requires recovery or initialization is still in progress", { cause: error });
      }
    }
    const marker = canonicalBytesV3(markerSchema, { format: 1, creationId: randomUUID(), identity: cacheIdentityV3(this.trust), legacyPredecessor: this.trust.legacyPredecessor }, MARKER_MAX);
    this.files.writeExclusive(loc.markerPath, marker); this.files.syncDirectory(loc.namespace);
    this.files.createDirectory(join(loc.namespace, "snapshots")); this.files.writeExclusive(loc.dbPath, new Uint8Array());
    const db = new DatabaseSync(loc.dbPath);
    await usingDatabase(db, async () => {
      this.configure(db); db.exec("PRAGMA encoding='UTF-8'; PRAGMA page_size=4096; PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE;");
      db.exec("BEGIN IMMEDIATE"); db.exec(`PRAGMA application_id=${APP_ID}; PRAGMA user_version=1; ${STATE_SCHEMA_V3}`);
      db.prepare("INSERT INTO cache_state VALUES(1,?,?,NULL)").run(marker, canonicalBytesV3(cacheStateV3Schema, createEmptyCacheStateV3(this.trust), CACHE_STATE_MAX_BYTES_V3));
      db.exec("COMMIT");
    });
    const fd = fs.openSync(loc.dbPath, "r+"); withStorageHandleV3(() => fs.fsyncSync(fd), () => fs.closeSync(fd));
    this.files.syncDirectory(loc.namespace);
  }
  private configure(db: DB): void {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=250; PRAGMA synchronous=EXTRA; PRAGMA cache_spill=OFF; PRAGMA temp_store=MEMORY;");
    if (process.platform === "darwin") db.exec("PRAGMA fullfsync=ON");
    if (scalar(db, "max_page_count=65536") !== 65536) throw unavailable("Catalog database exceeds page limit");
  }
  private open(loc: Location): { db: DB; identity: fs.Stats; marker: Uint8Array } {
    const names = this.files.entries(loc.namespace, 4);
    const expected = new Set(["created.json", "state.sqlite", "snapshots", "state.sqlite-journal"]);
    if (names.some(n => !expected.has(n))) throw unavailable("Unexpected catalog namespace entries");
    this.files.directory(join(loc.namespace, "snapshots"));
    const marker = this.files.read(loc.markerPath, MARKER_MAX), identity = this.files.file(loc.dbPath, STATE_DB_MAX);
    if (identity.size < 512) throw unavailable("Missing or incomplete catalog database");
    const fd = fs.openSync(loc.dbPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    withStorageHandleV3(() => {
      if (!sameFile(identity, fs.fstatSync(fd))) throw unavailable("Catalog database identity changed");
      const header = Buffer.alloc(100); if (fs.readSync(fd, header, 0, 100, 0) !== 100 || header.subarray(0, 16).toString() !== "SQLite format 3\0" ||
        header.readUInt16BE(16) !== 4096 || header[18] !== 1 || header[19] !== 1) throw unavailable("Invalid catalog database header");
    }, () => fs.closeSync(fd));
    try { this.files.file(loc.dbPath + "-journal", STATE_JOURNAL_MAX); } catch (e) { if (!isMissing(e)) throw e; }
    const db = new DatabaseSync(loc.dbPath, { allowExtension: false });
    try {
      if (!sameFile(identity, this.files.file(loc.dbPath, STATE_DB_MAX))) throw unavailable("Catalog database identity changed during open");
      this.configure(db);
      if (scalar(db, "encoding") !== "UTF-8" || scalar(db, "journal_mode") !== "delete" || scalar(db, "application_id") !== APP_ID || scalar(db, "user_version") !== 1 || scalar(db, "page_size") !== 4096 || scalar(db, "auto_vacuum") !== 0)
        throw unavailable("Unexpected catalog database settings");
      return { db, identity, marker };
    } catch (error) { try { db.close(); } catch { /* preserve the open failure */ } return storageError(error); }
  }
  private async load(db: DB, marker: Uint8Array): Promise<{ evaluated: EvaluatedCacheStateV3; name: string | null }> {
    const schemaMeta = db.prepare("SELECT count(*) AS n,max(octet_length(sql)) AS sqlBytes,max(octet_length(name)) AS nameBytes,max(octet_length(tbl_name)) AS tableBytes,max(octet_length(type)) AS typeBytes FROM sqlite_schema").get()!;
    if (schemaMeta.n !== 1 || typeof schemaMeta.sqlBytes !== "number" || schemaMeta.sqlBytes > 2048 || schemaMeta.nameBytes !== 11 || schemaMeta.tableBytes !== 11 || schemaMeta.typeBytes !== 5) throw unavailable("Unexpected catalog schema metadata");
    const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema").get();
    if (schema?.type !== "table" || schema.name !== "cache_state" || schema.tbl_name !== "cache_state" || schema.sql !== STATE_SCHEMA_V3) throw unavailable("Unexpected catalog schema");
    if (scalar(db, "integrity_check") !== "ok") throw unavailable("Catalog database integrity failure");
    const count = db.prepare("SELECT count(*) AS n FROM cache_state").get()!;
    if (count.n !== 1) throw unavailable("Catalog state singleton missing");
    const meta = db.prepare("SELECT id,typeof(marker) AS mt,length(marker) AS ml,typeof(state) AS st,length(state) AS sl,typeof(snapshot_name) AS nt,octet_length(snapshot_name) AS nl FROM cache_state").get()!;
    if (meta.id !== 1 || meta.mt !== "blob" || typeof meta.ml !== "number" || meta.ml < 1 || meta.ml > MARKER_MAX || meta.st !== "blob" || typeof meta.sl !== "number" || meta.sl < 1 || meta.sl > CACHE_STATE_MAX_BYTES_V3 || !((meta.nt === "null" && meta.nl === null) || (meta.nt === "text" && meta.nl === 108))) throw unavailable("Invalid catalog row byte bounds");
    const row = db.prepare("SELECT marker,state,snapshot_name FROM cache_state WHERE id=1").get()!;
    const markerBytes = row.marker as Uint8Array;
    if (!Buffer.from(marker).equals(markerBytes)) throw unavailable("Catalog creation marker differs");
    const parsedMarker = markerSchema.parse(parseJsonV3(marker, MARKER_MAX));
    if (!Buffer.from(canonicalBytesV3(markerSchema, parsedMarker, MARKER_MAX)).equals(marker)) throw unavailable("Noncanonical creation marker");
    const bytes = row.state as Uint8Array;
    const state = cacheStateV3Schema.parse(parseJsonV3(decoder.decode(bytes), CACHE_STATE_MAX_BYTES_V3));
    if (!Buffer.from(canonicalBytesV3(cacheStateV3Schema, state, CACHE_STATE_MAX_BYTES_V3)).equals(bytes)) throw unavailable("Noncanonical catalog state");
    if (JSON.stringify(parsedMarker.identity) !== JSON.stringify(state.identity) || JSON.stringify(parsedMarker.legacyPredecessor) !== JSON.stringify(state.legacyPredecessor)) throw unavailable("Catalog marker/state identity differs");
    const evaluated = await evaluateCacheStateV3(state, this.trust, this.clock());
    const name = row.snapshot_name as string | null;
    if (evaluated.current ? typeof name !== "string" || !snapshotName.test(name) || !name.startsWith(evaluated.current.approval.payload.snapshot.sha256 + "-") : name !== null) throw unavailable("Catalog snapshot pointer differs from authenticated head");
    return { evaluated, name };
  }
  async readState(): Promise<EvaluatedCacheStateV3> { return storageBoundary(() => this.readStateStorage()); }
  private async readStateStorage(): Promise<EvaluatedCacheStateV3> {
    const loc = await this.location(); const { db, identity, marker } = this.open(loc);
    return usingDatabase(db, async () => {
      db.exec("BEGIN"); const { evaluated } = await this.load(db, marker);
      if (!sameFile(identity, this.files.file(loc.dbPath, STATE_DB_MAX)) || !Buffer.from(this.files.read(loc.markerPath, MARKER_MAX)).equals(marker)) throw unavailable("Catalog storage identity changed");
      db.exec("COMMIT"); return evaluated;
    });
  }
  async readSnapshot(): Promise<{ evaluated: EvaluatedCacheStateV3; bytes: Uint8Array | null }> { return storageBoundary(() => this.readSnapshotStorage()); }
  private async readSnapshotStorage(): Promise<{ evaluated: EvaluatedCacheStateV3; bytes: Uint8Array | null }> {
    const loc = await this.location(); const { db, identity, marker } = this.open(loc);
    return usingDatabase(db, async () => {
      db.exec("BEGIN"); const { evaluated, name } = await this.load(db, marker);
      const bytes = evaluated.current && name ? readOwnedSnapshotV3(this.files, loc.namespace, name, evaluated.current) : null;
      this.checkIdentity(loc, identity, marker); db.exec("COMMIT"); return { evaluated, bytes };
    });
  }
  private checkIdentity(loc: Location, identity: fs.Stats, marker: Uint8Array): void {
    if (!sameFile(identity, this.files.file(loc.dbPath, STATE_DB_MAX)) || !Buffer.from(this.files.read(loc.markerPath, MARKER_MAX)).equals(marker)) throw unavailable("Catalog storage identity changed");
    try { this.files.file(loc.dbPath + "-journal", STATE_JOURNAL_MAX); } catch (error) { if (!isMissing(error)) throw error; }
  }
  async commit(candidateInput: unknown, input: Uint8Array, signal?: AbortSignal): Promise<EvaluatedCacheStateV3> {
    signal?.throwIfAborted();
    const started = performance.now();
    const deadline = () => { signal?.throwIfAborted(); if (performance.now() - started > 120_000) throw new CacheStorageFailureV3("io", "Catalog operation exceeded cooperative time budget"); };
    const candidate = typeof candidateInput === "string" || candidateInput instanceof Uint8Array ? parseManifestV3(candidateInput)
      : parseManifestV3(canonicalBytesV3(manifestV3Schema, candidateInput, 2 * 1024 * 1024));
    if (!(input instanceof Uint8Array) || input.byteLength > SNAPSHOT_MAX) throw new CacheStorageFailureV3("capacity", "Snapshot input exceeds limit");
    const bytes = new Uint8Array(input); byteIdentityV3(bytes, candidate);
    const before = await this.readState(); deadline();
    await proposeCacheTransitionV3(before.state, candidate, this.trust, this.clock()); deadline();
    const checked = await this.validator(new Uint8Array(bytes), parseManifestV3(canonicalBytesV3(manifestV3Schema, candidate, 2 * 1024 * 1024))); deadline();
    const approval = candidate.approval.payload;
    if (!checked || checked.schemaVersion !== 2 || checked.version !== approval.version || checked.catalogSha256 !== approval.catalogSha256 || checked.snapshotSha256 !== approval.snapshot.sha256 || checked.size !== approval.snapshot.size)
      throw new CacheStorageFailureV3("snapshot", "Full snapshot validator binding differs");
    return storageBoundary(async () => {
      const loc = await this.location(); deadline(); const { db, identity, marker } = this.open(loc);
      return usingDatabase(db, async () => {
        deadline(); db.exec("BEGIN IMMEDIATE");
        const current = await this.load(db, marker); deadline();
        const proposal = await proposeCacheTransitionV3(current.evaluated.state, candidate, this.trust, this.clock()); deadline();
        const name = storeOwnedSnapshotV3(this.files, loc.namespace, current.name, proposal.manifest, bytes); deadline();
        const result = await evaluateCacheStateV3(proposal.state, this.trust, this.clock()); deadline();
        if (!result.selection.eligible || !result.selection.policyFresh) throw new CacheStorageFailureV3("io", "Candidate ceased to be fresh during local staging");
        this.checkIdentity(loc, identity, marker);
        const encoded = canonicalBytesV3(cacheStateV3Schema, proposal.state, CACHE_STATE_MAX_BYTES_V3);
        db.prepare("UPDATE cache_state SET state=?,snapshot_name=? WHERE id=1").run(encoded, name);
        this.checkIdentity(loc, identity, marker); deadline();
        const finalNow = this.clock();
        if (!Number.isSafeInteger(finalNow) || finalNow < 0 || Object.is(finalNow, -0) ||
            result.state.derived.maximumIssuedAt - finalNow > 300_000 || candidate.policy.payload.issuedAt - finalNow > 300_000 || finalNow >= candidate.policy.payload.expiresAt)
          throw new CacheStorageFailureV3("io", "Candidate clock or freshness changed before commit");
        deadline(); db.exec("COMMIT"); this.checkIdentity(loc, identity, marker); return result;
      });
    }, signal);
  }

}
