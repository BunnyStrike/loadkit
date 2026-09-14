import { constants } from 'node:fs';
import { access, realpath, stat, statfs, readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, join, parse, isAbsolute, relative, posix, win32 } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import type { GameStorageLocation, GameStorageState } from '../../shared/game-storage';

const savedSchema = z.object({
  path: z.string().min(1).max(4096), anchor: z.string().min(1).max(4096), device: z.number().int().nonnegative(),
}).strict();
type Saved = z.infer<typeof savedSchema>;
export function defaultGameFolder(home: string, platform: NodeJS.Platform): string {
  return (platform === 'win32' ? win32 : posix).join(home, 'Games', 'Loadkit');
}
/** Only actual Linux mount points, never leftover directories from an unplugged card. */
export function linuxGameVolumes(mountinfo: string): string[] {
  const decode = (value: string) => value.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  return [...new Set(mountinfo.split('\n').flatMap(line => {
    const fields = line.split(' ');
    const mount = decode(fields[4] ?? '');
    return /^(\/run\/media\/[^/]+\/[^/]+|\/media\/[^/]+\/[^/]+)$/.test(mount) ? [mount] : [];
  }))];
}
export interface StorageFs {
  stat(path: string): Promise<{ dev: number; isDirectory(): boolean }>;
  realpath(path: string): Promise<string>;
  writable(path: string): Promise<void>;
  free(path: string): Promise<number>;
}
const nativeFs: StorageFs = {
  stat, realpath,
  writable: path => access(path, constants.W_OK | constants.X_OK),
  free: async path => { const s = await statfs(path); return s.bavail * s.bsize; },
};
function validRoot(path: string) {
  return isAbsolute(path) && path !== parse(path).root && !/[\x00-\x1f\x7f]/.test(path) && path.length <= 4096;
}
export async function inspectGameFolder(path: string, expected?: Saved, fs: StorageFs = nativeFs): Promise<{ location: GameStorageLocation; identity?: Saved }> {
  const location: GameStorageLocation = { id: createHash('sha256').update(path).digest('hex'), label: 'Game folder', path, status: 'unavailable', freeBytes: null };
  if (!validRoot(path)) return { location };
  let anchor = path;
  let st;
  try {
    while (true) {
      try { st = await fs.stat(anchor); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = dirname(anchor);
        if (parent === anchor) throw error;
        anchor = parent;
      }
    }
    if (!st.isDirectory()) return { location };
    const canonical = await fs.realpath(anchor);
    if (expected) {
      // Recheck the exact saved anchor, not a parent on another device. This is what
      // prevents a missing removable disk from turning into an internal-disk install.
      try {
        const savedStat = await fs.stat(expected.anchor);
        if (!savedStat.isDirectory() || savedStat.dev !== expected.device || st.dev !== expected.device || await fs.realpath(expected.anchor) !== expected.anchor) {
          location.status = 'changed'; return { location };
        }
        const suffix = relative(expected.anchor, path);
        if (path !== expected.path || isAbsolute(suffix) || suffix === '..' || suffix.startsWith('../') || suffix.startsWith('..\\')) {
          location.status = 'changed'; return { location };
        }
      } catch { location.status = 'missing'; return { location }; }
    }
    try { await fs.writable(anchor); }
    catch { location.status = 'read-only'; return { location }; }
    const free = await fs.free(anchor);
    location.freeBytes = Number.isSafeInteger(free) && free >= 0 ? free : null;
    location.status = location.freeBytes === null ? 'unavailable' : 'available';
    // Persist a canonical path so a symlink is never silently retargeted later.
    const canonicalRoot = join(canonical, path.slice(anchor.length));
    if (expected && canonicalRoot !== expected.path) { location.status = 'changed'; return { location }; }
    location.path = canonicalRoot;
    return { location, identity: { path: canonicalRoot, anchor: canonical, device: st.dev } };
  } catch { return { location }; }
}

export function createGameStorage(d: {
  home: string; platform: NodeJS.Platform; preferencePath: string;
  chooseDirectory(): Promise<string | null>;
  volumes?: () => Promise<string[]>;
  fs?: StorageFs;
}) {
  const fs = d.fs ?? nativeFs;
  let busy = false;
  const volumes = d.volumes ?? (async () => {
    if (d.platform !== 'linux') return [];
    try { return linuxGameVolumes(await readFile('/proc/self/mountinfo', 'utf8')); } catch { return []; }
  });
  async function saved(): Promise<Saved | null> {
    try {
      const raw = await readFile(d.preferencePath, 'utf8');
      if (raw.length > 16384) throw new Error('Invalid storage preference');
      return savedSchema.parse(JSON.parse(raw));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Could not read your saved game folder. Choose a folder again.');
    }
  }
  async function choices() {
    const home = await inspectGameFolder(defaultGameFolder(d.home, d.platform), undefined, fs);
    home.location.id = 'home'; home.location.label = 'Home folder';
    const paths = (await volumes()).slice(0, 32);
    const external = await Promise.all(paths.map(async mount => {
      const checked = await inspectGameFolder(join(mount, 'Games', 'Loadkit'), undefined, fs);
      try {
        if (!(await fs.stat(mount)).isDirectory() || (await fs.stat(mount)).dev === (await fs.stat(dirname(mount))).dev) checked.location.status = 'missing';
      } catch { checked.location.status = 'missing'; }
      checked.location.label = mount.split('/').pop() || 'Removable drive';
      return checked;
    }));
    return [home, ...external];
  }
  async function get(): Promise<GameStorageState> {
    const options = await choices();
    const prior = await saved();
    const selected = prior ? await inspectGameFolder(prior.path, prior, fs) : options[0];
    return { selected: { ...selected.location, label: prior ? 'Saved game folder' : selected.location.label }, remembered: !!prior, choices: options.map(v => v.location) };
  }
  async function remember(path: string, expected?: Saved) {
    const result = await inspectGameFolder(path, expected, fs);
    if (result.location.status !== 'available' || !result.identity) throw new Error('That folder is not available for game installation.');
    await mkdir(dirname(d.preferencePath), { recursive: true });
    const temp = `${d.preferencePath}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(result.identity), { mode: 0o600, flag: 'wx' });
    await rename(temp, d.preferencePath);
  }
  async function change(action: () => Promise<void>) {
    if (busy) throw new Error('A folder choice is already in progress.');
    busy = true;
    try { await action(); return await get(); } finally { busy = false; }
  }
  return {
    get,
    select: (id: string) => change(async () => {
      const choice = (await choices()).find(v => v.location.id === id);
      if (!choice || choice.location.status !== 'available') throw new Error('That drive is no longer available.');
      await remember(choice.location.path, choice.identity);
    }),
    browse: () => change(async () => { const path = await d.chooseDirectory(); if (path) await remember(path); }),
    /** Executor must call immediately before creating/writing an installation. No fallback. */
    async validate(requiredBytes: number) {
      if (!Number.isSafeInteger(requiredBytes) || requiredBytes < 0) throw new Error('Installation size is unknown.');
      const state = await get();
      if (state.selected.status !== 'available' || state.selected.freeBytes === null) throw new Error('Your game folder is unavailable. Choose a folder before installing.');
      if (state.selected.freeBytes < requiredBytes) throw new Error('Not enough free space in your game folder.');
      return state.selected.path;
    },
  };
}
