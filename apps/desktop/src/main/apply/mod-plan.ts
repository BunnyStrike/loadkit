import type { ModFile } from '../../shared/mods';
import type { FileImage, ModReceipt } from './mod-ledger';
export type DiskFiles = ReadonlyMap<string, FileImage>;
export function sameImage(a: FileImage, b: FileImage): boolean {
  return a === null ? b === null : b !== null && a.sha256 === b.sha256 && a.size === b.size;
}
/** What Half-Life writes into every mod folder as it is played, whatever a release lists: config and saves, sprays
 *  (custom.hpk, tempdecal.wad, logos/), the multiplayer model preview and muted players. Without them a mod removed after
 *  someone sprayed once left a folder that counted as someone else's, and could not be installed again. */
const ENGINE_WRITES = ['config.cfg', 'save/', 'custom.hpk', 'tempdecal.wad', 'logos/remapped.bmp', 'models/player/remapped.bmp', 'voice_ban.dt'];
/** Screenshots: the map's name and four digits, at the top of the mod folder. */
const SCREENSHOT = /^[^/]+\d{4}\.(?:bmp|tga)$/;
/** Files the game itself rewrites (config, saves): relative to the mod folder, a trailing `/` names a folder. Half-Life's own
 *  (ENGINE_WRITES, screenshots) always count, on top of the release's `patterns`. */
export function mutableMatcher(folder: string, patterns: readonly string[]): (path: string) => boolean {
  const rules = [...ENGINE_WRITES, ...patterns.map((p) => p.normalize('NFC').toLowerCase())];
  const prefix = `${folder.normalize('NFC').toLowerCase()}/`;
  return (path) => {
    const lower = path.normalize('NFC').toLowerCase();
    if (!lower.startsWith(prefix)) return false;
    const relative = lower.slice(prefix.length);
    return SCREENSHOT.test(relative) || rules.some((r) => (r.endsWith('/') ? relative.startsWith(r) : relative === r));
  };
}
/** What counts as the game's own files for receipts, from what each remembers of its release. */
export function receiptMutable(
  ...receipts: (ModReceipt | null | undefined)[]
): (path: string) => boolean {
  const known = receipts.filter((r): r is ModReceipt => !!r);
  if (!known.length) return () => false;
  return mutableMatcher(known[0].folder, known.flatMap((r) => r.snapshot?.mutablePaths ?? []));
}
export function planModDelta(
  previous: ModReceipt | null,
  next: readonly ModFile[] | null,
  current: DiskFiles,
  otherOwned: ReadonlySet<string>,
  /** Update and remove never overwrite or delete these: the game owns them once they exist. */
  isMutable: (path: string) => boolean = () => false,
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
    if (isMutable(path)) {
      // Only a missing default is put back; whatever is on disk (edited, saved over) is the person's.
      if (after && disk === null) writes.push({ path, source: 'staged' });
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
