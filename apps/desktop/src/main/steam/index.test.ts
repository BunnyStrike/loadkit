import { describe, it, expect, vi } from 'vitest';
import { createSteamService } from './index';
import { parse } from './vdf';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

function fakeDeps() {
  const files = new Map<string, Buffer>(); // shortcutsVdf path -> buffer
  const written: string[] = [];
  const images = new Set<string>(); // paths pushArtwork has actually written, backing imageExists
  return {
    platform: 'linux' as NodeJS.Platform,
    loadkitExe: '/opt/Loadkit',
    root: '/steam',
    users: [
      { id: '1', configDir: '/steam/userdata/1/config', shortcutsVdf: '/steam/userdata/1/config/shortcuts.vdf', gridDir: '/steam/userdata/1/config/grid' },
      { id: '2', configDir: '/steam/userdata/2/config', shortcutsVdf: '/steam/userdata/2/config/shortcuts.vdf', gridDir: '/steam/userdata/2/config/grid' },
    ],
    chromePresent: true,
    files, written, images,
    readFile: (p: string) => files.get(p) ?? null,
    writeFile: (p: string, b: Buffer) => { files.set(p, b); },
    ensureDir: () => {},
    fetchBuf: async () => Buffer.from('img'),
    toJpeg: (b: Buffer) => b,
    toPng: (b: Buffer) => b,
    writeImage: (p: string) => { images.add(p); written.push(p); },
    imageExists: (p: string) => images.has(p),
    removeImage: (p: string) => { images.delete(p); },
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

  // Steam reads shortcuts.vdf's `icon` field as a filesystem path. Pointing it at a file that
  // doesn't exist just gives Steam a broken reference, so the path is only wired up once
  // pushArtwork has actually put a file there.
  it('wires the resolved icon into the shortcut icon field, once the file actually exists', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    await svc.addToSteam({ ...entry, art: { ...entry.art, icon: { url: 'i' } } });
    const obj = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!);
    const iconField = obj.shortcuts[0].icon as string;
    // Points at a real, actually-written file — not just a plausible-looking path.
    expect(iconField).toMatch(/^\/steam\/userdata\/1\/config\/grid\/.+_icon\.png$/);
    expect(d.images.has(iconField)).toBe(true);
  });

  it('leaves the shortcut icon field empty when no icon asset resolves', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    await svc.addToSteam(entry); // no icon in art
    const obj = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!);
    expect(obj.shortcuts[0].icon).toBe('');
  });
});

describe('SteamService.getStatus', () => {
  it('reports installed + user count + chrome', () => {
    const svc = createSteamService(fakeDeps());
    const s = svc.getStatus();
    expect(s).toEqual({ steamInstalled: true, userCount: 2, chrome: 'present' });
  });
});
