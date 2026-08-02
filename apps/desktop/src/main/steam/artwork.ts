import { join } from 'node:path';
import type { AppEntry } from '../../shared/types';

export interface ArtworkDeps {
  fetchBuf: (url: string) => Promise<Buffer>;
  toJpeg: (buf: Buffer) => Buffer;
  write: (path: string, buf: Buffer) => void;
  exists: (path: string) => boolean;
  remove: (path: string) => void;
}
export interface ArtSet { cover?: string; hero?: string; logo?: string }

export function resolveArt(entry: AppEntry): ArtSet {
  return {
    cover: entry.art['cover-2:3']?.url,
    hero: entry.art['hero-wide']?.url,
    logo: entry.art['logo-transparent']?.url,
  };
}

export async function pushArtwork(gridDir: string, gridId: string, art: ArtSet, deps: ArtworkDeps): Promise<string[]> {
  const warnings: string[] = [];
  const targets: Array<[string | undefined, string]> = [
    [art.cover, `${gridId}p.jpg`],
    [art.hero, `${gridId}.jpg`],
    [art.hero, `${gridId}_hero.jpg`],
    [art.logo, `${gridId}_logo.jpg`],
  ];
  for (const [url, filename] of targets) {
    if (!url) continue;
    const path = join(gridDir, filename);
    if (deps.exists(path)) continue; // cached
    try {
      const buf = deps.toJpeg(await deps.fetchBuf(url));
      deps.write(path, buf);
    } catch (err) {
      warnings.push(`artwork ${filename}: ${String(err)}`);
    }
  }
  return warnings;
}

export function removeArtwork(gridDir: string, gridId: string, bigId: string, deps: ArtworkDeps): void {
  for (const f of [`${gridId}p.jpg`, `${gridId}.jpg`, `${gridId}_hero.jpg`, `${gridId}_logo.jpg`, `${bigId}.jpg`]) {
    deps.remove(join(gridDir, f));
  }
}
