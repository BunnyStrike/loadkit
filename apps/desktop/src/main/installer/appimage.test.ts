import { describe, it, expect, vi } from 'vitest';
import { appImagePath, isAppImageInstalled, downloadAppImage, runAppImage, removeAppImage } from './appimage';
import type { AppImageDeps } from './appimage';

async function* body(chunks: Uint8Array[]) { for (const c of chunks) yield c; }
const chunk = (n: number) => new Uint8Array(n);

function fakeDeps(over: Partial<AppImageDeps> = {}): AppImageDeps & { written: number } {
  const state = { written: 0 };
  return {
    written: 0,
    fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]) })),
    ensureDir: vi.fn(),
    writeChunk: vi.fn((_p, c) => { state.written += c.length; }),
    chmod: vi.fn(),
    remove: vi.fn(),
    exists: vi.fn(() => false),
    get _w() { return state.written; },
    ...over,
  } as any;
}

describe('appimage', () => {
  it('appImagePath → ~/Applications/<name>.AppImage', () => {
    expect(appImagePath('OBS Studio', '/home/deck')).toBe('/home/deck/Applications/OBS Studio.AppImage');
  });
  it('isAppImageInstalled reflects exists()', () => {
    expect(isAppImageInstalled('/p', () => true)).toBe(true);
  });
  it('downloadAppImage streams byte-progress, writes, chmods +x, resolves ok', async () => {
    const seen: (number | null)[] = [];
    const deps = fakeDeps();
    const res = await downloadAppImage('http://x/app.AppImage', '/home/deck/Applications/app.AppImage', deps, (p) => seen.push(p.percent));
    expect(res.ok).toBe(true);
    expect(deps.chmod).toHaveBeenCalledWith('/home/deck/Applications/app.AppImage', 0o755);
    expect(seen).toEqual([50, 100]); // 50/100 then 100/100
  });
  it('downloadAppImage returns ok:false + removes partial on !res.ok', async () => {
    const deps = fakeDeps({ fetch: vi.fn(async () => ({ ok: false, status: 404, contentLength: null, body: body([]) })) });
    const res = await downloadAppImage('http://x', '/p', deps, () => {});
    expect(res.ok).toBe(false);
    expect(deps.remove).toHaveBeenCalledWith('/p');
  });
  it('runAppImage spawns the file detached with an error handler', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    runAppImage('/p/app.AppImage', spawn);
    expect(spawn).toHaveBeenCalledWith('/p/app.AppImage', [], { detached: true, stdio: 'ignore' });
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
  });
  it('removeAppImage calls rm', () => {
    const rm = vi.fn();
    removeAppImage('/p', rm);
    expect(rm).toHaveBeenCalledWith('/p');
  });
});
