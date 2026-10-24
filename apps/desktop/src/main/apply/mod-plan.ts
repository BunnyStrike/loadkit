import type { ModFile } from '../../shared/mods';
import type { FileImage, ModReceipt } from './mod-ledger';
export type DiskFiles = ReadonlyMap<string, FileImage>;
export function sameImage(a: FileImage, b: FileImage): boolean {
  return a === null ? b === null : b !== null && a.sha256 === b.sha256 && a.size === b.size;
}
export function planModDelta(
  previous: ModReceipt | null,
  next: readonly ModFile[] | null,
  current: DiskFiles,
  otherOwned: ReadonlySet<string>,
) {
  const old = new Map(previous?.files.map((f) => [f.path, f]) ?? []);
  const incoming = new Map(next?.map((f) => [f.path, f]) ?? []);
  const writes: { path: string; source: 'staged' | 'original' }[] = [];
  const deletes: string[] = [];
  const conflicts: { path: string; reason: string }[] = [];
  for (const path of new Set([...old.keys(), ...incoming.keys()])) {
    const before = old.get(path),
      after = incoming.get(path),
      disk = current.get(path);
    if (disk === undefined) {
      conflicts.push({ path, reason: 'Cannot inspect this file' });
      continue;
    }
    if ([...otherOwned].some((p) => p.toLowerCase() === path.toLowerCase())) {
      conflicts.push({ path, reason: 'Another recipe owns this file' });
      continue;
    }
    if (before ? !sameImage(disk, before.installed) : disk !== null) {
      conflicts.push({ path, reason: before ? 'Owned file changed' : 'Unmanaged file exists' });
      continue;
    }
    if (after) {
      if (!sameImage(disk, after)) writes.push({ path, source: 'staged' });
    } else if (before?.original) writes.push({ path, source: 'original' });
    else if (disk) deletes.push(path);
  }
  return conflicts.length ? { writes: [], deletes: [], conflicts } : { writes, deletes, conflicts };
}
