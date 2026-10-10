import { createHash, randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { join } from "node:path";
import type { ManifestV3 } from "../protocol-v3";
import { CacheFilesV3, CacheStorageFailureV3, isMissing, unavailable } from "./files";
export const SNAPSHOT_MAX = 32 * 1024 * 1024, SNAPSHOT_AREA_MAX = 256 * 1024 * 1024, SNAPSHOT_FILES_MAX = 512;
export const SNAPSHOT_NAME_V3 = /^[a-f0-9]{64}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.sqlite$/;
const stageName = /^\.stage-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function byteIdentityV3(bytes: Uint8Array, manifest: ManifestV3): void {
  const expected = manifest.approval.payload.snapshot;
  if (bytes.byteLength !== expected.size || bytes.byteLength > SNAPSHOT_MAX || createHash("sha256").update(bytes).digest("hex") !== expected.sha256)
    throw new CacheStorageFailureV3("snapshot", "Catalog snapshot byte identity differs");
}
export function readOwnedSnapshotV3(files: CacheFilesV3, namespace: string, name: string, manifest: ManifestV3): Uint8Array {
  if (!SNAPSHOT_NAME_V3.test(name) || !name.startsWith(manifest.approval.payload.snapshot.sha256 + "-")) throw unavailable("Invalid owned snapshot name");
  let bytes: Uint8Array;
  try { bytes = files.read(join(namespace, "snapshots", name), SNAPSHOT_MAX); }
  catch (error) { if (isMissing(error)) throw new CacheStorageFailureV3("snapshot", "Catalog snapshot is missing"); throw error; }
  byteIdentityV3(bytes, manifest); return bytes;
}
/** Caller holds the state DB writer transaction. Never invoked during network IO. */
export function storeOwnedSnapshotV3(files: CacheFilesV3, namespace: string, currentName: string | null, manifest: ManifestV3, bytes: Uint8Array): string {
  const directory = join(namespace, "snapshots"), names = files.entries(directory, SNAPSHOT_FILES_MAX);
  let used = 0;
  for (const name of names) {
    if (!SNAPSHOT_NAME_V3.test(name) && !stageName.test(name)) throw unavailable("Unexpected snapshot directory entry");
    used += files.file(join(directory, name), SNAPSHOT_MAX).size;
    if (used > SNAPSHOT_AREA_MAX) throw new CacheStorageFailureV3("capacity", "Snapshot directory byte capacity exceeded");
  }
  if (currentName?.startsWith(manifest.approval.payload.snapshot.sha256 + "-")) {
    try { readOwnedSnapshotV3(files, namespace, currentName, manifest); return currentName; }
    catch (error) { if (!(error instanceof CacheStorageFailureV3) || error.reason !== "snapshot") throw error; }
  }
  if (names.length >= SNAPSHOT_FILES_MAX || used + bytes.byteLength > SNAPSHOT_AREA_MAX)
    throw new CacheStorageFailureV3("capacity", "Snapshot capacity unavailable; retained files need trusted cleanup");
  byteIdentityV3(bytes, manifest);
  const uuid = randomUUID(), temporary = join(directory, `.stage-${uuid}`);
  const name = `${manifest.approval.payload.snapshot.sha256}-${uuid}.sqlite`, final = join(directory, name);
  try { files.file(final, SNAPSHOT_MAX); throw unavailable("Snapshot destination already exists"); }
  catch (error) { if (!isMissing(error)) throw error; }
  files.writeExclusive(temporary, bytes);
  // Read back the exact durable bytes before naming them in a state transaction.
  byteIdentityV3(files.read(temporary, SNAPSHOT_MAX), manifest);
  renameSync(temporary, final); files.syncDirectory(directory);
  byteIdentityV3(files.read(final, SNAPSHOT_MAX), manifest);
  return name;
}
