import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A remembered windowed size. Deliberately SIZE ONLY, no x/y: restoring a position means
 *  handling a monitor that has since been unplugged, a resolution change, and a window placed
 *  where the user can no longer reach its title bar. Size alone is what was asked for and has
 *  none of those failure modes. */
export interface WindowSize { width: number; height: number }

/** Mirrors `WINDOWED_MODE`'s floor in ./window.ts. A saved size below this came from a corrupt
 *  file or a hand edit, not from a window the user could actually have made. */
const MIN_WIDTH = 960;
const MIN_HEIGHT = 640;
/** A sanity ceiling. Guards against a garbage value making an unusable window on a machine
 *  whose displays have since changed — comfortably above any real desktop. */
const MAX_DIMENSION = 16384;

function sizePath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'window-size.json');
}

function isUsable(value: unknown): value is WindowSize {
  if (typeof value !== 'object' || value === null) return false;
  const { width, height } = value as { width?: unknown; height?: unknown };
  return typeof width === 'number' && Number.isFinite(width) && width >= MIN_WIDTH && width <= MAX_DIMENSION
    && typeof height === 'number' && Number.isFinite(height) && height >= MIN_HEIGHT && height <= MAX_DIMENSION;
}

/** Reads the remembered windowed size, or `null` when there isn't a usable one. Fail-soft on
 *  every problem — no file yet (fresh install), unparseable JSON, or values outside the sane
 *  range — mirroring presentation-store.ts and the other small JSON stores in this directory.
 *  `null` means "no opinion", and the caller falls back to the default size. */
export function readWindowSize(userDataDir: string): WindowSize | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(sizePath(userDataDir), 'utf8'));
    return isUsable(raw) ? { width: Math.round(raw.width), height: Math.round(raw.height) } : null;
  } catch {
    return null;
  }
}

/** Persists the windowed size. Never throws — a failed write just means the size doesn't survive
 *  a restart, not a crash. A size below the minimum is DROPPED rather than written, so a
 *  transient bogus measurement can't poison the next launch. */
export function writeWindowSize(userDataDir: string, size: WindowSize): void {
  if (!isUsable(size)) return;
  try {
    const p = sizePath(userDataDir);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) }));
  } catch {
    /* ignore — see doc comment above */
  }
}
