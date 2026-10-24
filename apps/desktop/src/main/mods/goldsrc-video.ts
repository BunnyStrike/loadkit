import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { atomicBytes, regularBytes } from '../apply/mod-files';

/** Half-Life's engine stores its video mode for every mod in one place. Under Proton that is the
 *  prefix's user.reg; a mod launched with -w/-h saves its mode there too, so Loadkit puts the
 *  previous mode back once the game has exited. */
const SECTION = '[Software\\\\Valve\\\\Half-Life\\\\Settings]';
export interface VideoMode {
  width: number;
  height: number;
}

function section(text: string): { start: number; end: number } | null {
  const start = text.indexOf(`\n${SECTION}`);
  if (start < 0) return null;
  const next = text.indexOf('\n[', start + 1);
  return { start: start + 1, end: next < 0 ? text.length : next };
}
const dword = (body: string, name: string): RegExpMatchArray[] =>
  [...body.matchAll(new RegExp(`^"${name}"=dword:([0-9a-f]{8})$`, 'gm'))];

export function readVideoMode(text: string): VideoMode | null {
  const range = section(text);
  if (!range) return null;
  const body = text.slice(range.start, range.end);
  const width = dword(body, 'DisplayWidth'),
    height = dword(body, 'DisplayHeight');
  if (width.length !== 1 || height.length !== 1) return null;
  return { width: parseInt(width[0][1], 16), height: parseInt(height[0][1], 16) };
}

/** Changes only the two mode values; anything else about the file must stay byte-identical. */
export function withVideoMode(text: string, mode: VideoMode): string {
  const range = section(text);
  if (!range || !readVideoMode(text)) throw new Error('Half-Life video settings are unavailable');
  const hex = (n: number) => n.toString(16).padStart(8, '0');
  const body = text
    .slice(range.start, range.end)
    .replace(/^"DisplayWidth"=dword:[0-9a-f]{8}$/m, `"DisplayWidth"=dword:${hex(mode.width)}`)
    .replace(/^"DisplayHeight"=dword:[0-9a-f]{8}$/m, `"DisplayHeight"=dword:${hex(mode.height)}`);
  return text.slice(0, range.start) + body + text.slice(range.end);
}

const record = z
  .object({
    prefix: z.string().startsWith('/'),
    previous: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
    applied: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  })
  .strict();
const sameMode = (a: VideoMode | null, b: VideoMode) => !!a && a.width === b.width && a.height === b.height;

/** Before a launch that forces `applied`: remember the user's own mode. A restore still pending
 *  from an earlier run keeps its `previous` (the user's mode) and adopts the new `applied`, so a
 *  different screen this time (a docked Deck) can still be put back. */
export async function rememberVideoMode(file: string, prefix: string, applied: VideoMode): Promise<void> {
  try {
    const pending = record.parse(JSON.parse((await regularBytes(file, 4096)).toString()));
    if (!sameMode(pending.applied, applied)) await atomicBytes(file, Buffer.from(JSON.stringify({ ...pending, applied })));
    return;
  } catch (error) {
    // A damaged record can never be restored; drop it and remember afresh.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await rm(file, { force: true });
  }
  let previous: VideoMode | null;
  try {
    previous = readVideoMode((await regularBytes(join(prefix, 'user.reg'), 16 * 1024 * 1024)).toString('utf8'));
  } catch {
    return; // first run: Steam creates the prefix, nothing to restore
  }
  if (!previous || sameMode(previous, applied)) return;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await atomicBytes(file, Buffer.from(JSON.stringify({ prefix, previous, applied })));
}

/** Any process of this user with the prefix's Wine server alive would rewrite user.reg on exit. */
export async function prefixBusy(prefix: string, proc = '/proc'): Promise<boolean> {
  for (const pid of await readdir(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if ((await readFile(join(proc, pid, 'comm'), 'utf8')).trim() === 'wineserver') return true;
      const env = (await readFile(join(proc, pid, 'environ'), 'utf8')).split('\0');
      if (env.some((v) => v === `WINEPREFIX=${prefix}` || v === `WINEPREFIX=${prefix}/`)) return true;
    } catch {
      // Other users' or exited processes.
    }
  }
  return false;
}

/** After the game exits: put the remembered mode back if the value is still the one Loadkit forced.
 *  A different value means the user changed it in-game; keep theirs. */
export async function restoreVideoMode(file: string, busy: (prefix: string) => Promise<boolean> = prefixBusy): Promise<'restored' | 'kept' | 'none' | 'waiting'> {
  let saved: z.infer<typeof record>;
  try {
    saved = record.parse(JSON.parse((await regularBytes(file, 4096)).toString()));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
    await rm(file, { force: true }); // damaged: nothing trustworthy to restore
    return 'none';
  }
  if (await busy(saved.prefix)) return 'waiting';
  const path = join(saved.prefix, 'user.reg');
  let bytes: Buffer;
  try {
    bytes = await regularBytes(path, 16 * 1024 * 1024);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await unlink(file); // the prefix was reset: Steam starts Half-Life afresh
    return 'kept';
  }
  const text = bytes.toString('utf8');
  let outcome: 'restored' | 'kept' = 'kept';
  if (Buffer.from(text, 'utf8').equals(bytes) && sameMode(readVideoMode(text), saved.applied)) {
    const mode = (await stat(path)).mode & 0o777;
    const temp = `${path}.loadkit-${randomUUID()}.tmp`;
    try {
      const handle = await open(temp, 'wx', mode);
      try {
        await handle.writeFile(withVideoMode(text, saved.previous));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    outcome = 'restored';
  }
  await unlink(file);
  return outcome;
}
