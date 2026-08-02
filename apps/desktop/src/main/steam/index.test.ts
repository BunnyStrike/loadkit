import { describe, it, expect, vi } from 'vitest';
import { createSteamService } from './index';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

function fakeDeps() {
  const files = new Map<string, Buffer>(); // shortcutsVdf path -> buffer
  const written: string[] = [];
  return {
    platform: 'linux' as NodeJS.Platform,
    loadkitExe: '/opt/Loadkit',
    root: '/steam',
    users: [
      { id: '1', configDir: '/steam/userdata/1/config', shortcutsVdf: '/steam/userdata/1/config/shortcuts.vdf', gridDir: '/steam/userdata/1/config/grid' },
      { id: '2', configDir: '/steam/userdata/2/config', shortcutsVdf: '/steam/userdata/2/config/shortcuts.vdf', gridDir: '/steam/userdata/2/config/grid' },
    ],
    chromePresent: true,
    files, written,
    readFile: (p: string) => files.get(p) ?? null,
    writeFile: (p: string, b: Buffer) => { files.set(p, b); },
    ensureDir: () => {},
    fetchBuf: async () => Buffer.from('img'),
    toJpeg: (b: Buffer) => b,
    writeImage: (p: string) => { written.push(p); },
    imageExists: () => false,
    removeImage: () => {},
  };
}

describe('SteamService.addToSteam', () => {
  it('writes a shortcut + artwork to every user and flags restart', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    const res = await svc.addToSteam({ ...entry, art: { ...entry.art, 'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l' } } });
    expect(res.added).toBe(true);
    expect(res.needsSteamRestart).toBe(true);
    // one shortcuts.vdf written per user
    expect(d.files.has('/steam/userdata/1/config/shortcuts.vdf')).toBe(true);
    expect(d.files.has('/steam/userdata/2/config/shortcuts.vdf')).toBe(true);
    // artwork written into both grid dirs
    expect(d.written.some((p) => p.startsWith('/steam/userdata/1/config/grid/'))).toBe(true);
    expect(d.written.some((p) => p.startsWith('/steam/userdata/2/config/grid/'))).toBe(true);
  });

  it('a corrupt user vdf is skipped with a warning; other users still succeed', async () => {
    const d = fakeDeps();
    // Force user 1 corrupt deterministically: readFile THROWS for that path.
    const baseRead = d.readFile;
    d.readFile = (p: string) => {
      if (p === '/steam/userdata/1/config/shortcuts.vdf') throw new Error('EIO corrupt');
      return baseRead(p);
    };
    const svc = createSteamService(d);
    const res = await svc.addToSteam(entry);
    expect(res.warnings.some((w) => w.includes('user 1'))).toBe(true);
    expect(res.added).toBe(true); // user 2 still succeeded
    expect(d.files.has('/steam/userdata/1/config/shortcuts.vdf')).toBe(false); // user 1 never written
    expect(d.files.has('/steam/userdata/2/config/shortcuts.vdf')).toBe(true);
  });
});

describe('SteamService.getStatus', () => {
  it('reports installed + user count + chrome', () => {
    const svc = createSteamService(fakeDeps());
    const s = svc.getStatus();
    expect(s).toEqual({ steamInstalled: true, userCount: 2, chrome: 'present' });
  });
});
