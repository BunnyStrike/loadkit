import { join } from 'node:path';
import type { AppEntry, AssetKind, ResolvedAsset } from '../../shared/types';

/** Bump when the mapping or encoding changes. `pushArtwork` skips files that already exist, so
 *  without a version stamp every machine that has ever added a Loadkit shortcut keeps the art
 *  written by the OLD mapping forever — the wrong-ratio capsule and the alpha-less logo would
 *  survive this entire fix. A stamp mismatch forces exactly one re-push. */
export const ART_VERSION = 2;

/** The stamp is PER SHORTCUT, not per grid directory — every user shares ONE grid dir for their
 *  whole library, and `pushArtwork` runs once per shortcut. A directory-wide stamp was only ever
 *  coherent while `addToSteam` (one entry per call) was the sole caller: `refreshArtwork` loops
 *  every catalog entry against the SAME gridDir, so the first entry repaired its slots and
 *  stamped the directory, and entries 2..n then saw `current === true` and skipped every file
 *  already on disk — i.e. exactly the ART_VERSION-1 wrong-ratio capsules and JPEG logos this
 *  version exists to replace, permanently marked repaired. Keying the stamp on `gridId` makes
 *  the staleness decision match what `pushArtwork` actually writes (one shortcut's slots), which
 *  also means a persistently failing shortcut retries only ITSELF instead of forcing the whole
 *  library to be re-fetched on every launch. Cost: one empty dotfile per shortcut in the grid
 *  dir — Steam only ever looks for `<appid>.<ext>` there, so the dotfiles are inert. */
function stampPath(gridDir: string, gridId: string): string {
  return join(gridDir, `.loadkit-art-${gridId}-${ART_VERSION}`);
}

export interface ArtworkDeps {
  fetchBuf: (url: string) => Promise<Buffer>;
  toJpeg: (buf: Buffer) => Buffer;
  toPng: (buf: Buffer) => Buffer;
  write: (path: string, buf: Buffer) => void;
  exists: (path: string) => boolean;
  remove: (path: string) => void;
}

export type ArtMap = Partial<Record<AssetKind, ResolvedAsset>>;

const iconName = (id: string) => `${id}_icon.png`;

/** Steam's library slots. `<id>.jpg` is the ~2.14:1 HORIZONTAL CAPSULE — not the hero.
 *  Extension matches encoding: photographic kinds are JPEG, logo and icon are PNG (they need
 *  alpha; JPEG has none). */
const SLOTS: Array<[AssetKind, (id: string) => string, 'png' | 'jpeg']> = [
  ['cover-2:3', (id) => `${id}p.jpg`, 'jpeg'],
  ['capsule-wide', (id) => `${id}.jpg`, 'jpeg'],
  ['hero-wide', (id) => `${id}_hero.jpg`, 'jpeg'],
  // PNG, always: this is the only slot with alpha, and JPEG silently destroys it.
  ['logo-transparent', (id) => `${id}_logo.png`, 'png'],
  // No icon was ever written before this fix, so shortcuts showed Steam's generic placeholder.
  // PNG too — icons commonly carry alpha.
  ['icon', iconName, 'png'],
];

/** Where `pushArtwork` writes the icon slot, for callers (shortcut.ts's `iconPath`) that need to
 *  know the path WITHOUT duplicating the naming rule. */
export function iconGridPath(gridDir: string, gridId: string): string {
  return join(gridDir, iconName(gridId));
}

export function resolveArt(entry: AppEntry): ArtMap {
  return entry.art ?? {};
}

export async function pushArtwork(gridDir: string, gridId: string, art: ArtMap, deps: ArtworkDeps): Promise<string[]> {
  const warnings: string[] = [];
  const stamp = stampPath(gridDir, gridId);
  const current = deps.exists(stamp);

  for (const [kind, name, encoding] of SLOTS) {
    // A ref-only asset is resolved on the user's machine by art/resolve.ts, which fills in
    // `url` before we get here. Nothing to do if it is still unresolved.
    const url = art[kind]?.url;
    if (!url) continue;
    const path = join(gridDir, name(gridId));
    if (current && deps.exists(path)) continue;
    try {
      const raw = await deps.fetchBuf(url);
      deps.write(path, encoding === 'png' ? deps.toPng(raw) : deps.toJpeg(raw));
    } catch (err) {
      warnings.push(`artwork ${name(gridId)}: ${String(err)}`);
    }
  }
  // Only stamp a CLEAN run. A partial failure (e.g. a network blip on one slot) must not
  // permanently mark the directory "current" — that would leave the failed slot on the OLD
  // mapping forever, since a stamped directory is never revisited. Withholding the stamp keeps
  // the whole directory eligible for a later retry, at the cost of re-touching slots that already
  // succeeded (cheap and idempotent — correctness over efficiency here).
  if (!current && warnings.length === 0) {
    try { deps.write(stamp, Buffer.alloc(0)); } catch { /* stamp is an optimisation, not state */ }
  }
  return warnings;
}

export function removeArtwork(gridDir: string, gridId: string, bigId: string, deps: ArtworkDeps): void {
  // Legacy .jpg names are removed too — a shortcut added before ART_VERSION 2 wrote those.
  const names = [`${gridId}p`, `${gridId}`, `${gridId}_hero`, `${gridId}_logo`, `${gridId}_icon`, `${bigId}`];
  for (const n of names) for (const ext of ['png', 'jpg']) deps.remove(join(gridDir, `${n}.${ext}`));
  // This shortcut's own stamp goes with its art — leaving it behind would accumulate a dotfile
  // per removed shortcut in a grid dir that is never cleaned up by anything else.
  deps.remove(stampPath(gridDir, gridId));
}
