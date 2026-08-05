import { describe, it, expect, vi } from 'vitest';
import { steamLaunchSpec, launchExternal, NotImplementedError } from './launch';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

describe('steamLaunchSpec', () => {
  it('linux → flatpak Chrome kiosk with the url', () => {
    const spec = steamLaunchSpec(entry, 'linux');
    expect(spec.exe).toBe('/usr/bin/flatpak');
    expect(spec.launchOptions).toContain('com.google.Chrome');
    expect(spec.launchOptions).toContain('--kiosk');
    expect(spec.launchOptions).toContain('https://netflix.com');
  });
  it('darwin/win32 throw NotImplementedError', () => {
    expect(() => steamLaunchSpec(entry, 'darwin')).toThrow(NotImplementedError);
    expect(() => steamLaunchSpec(entry, 'win32')).toThrow(NotImplementedError);
  });
});

describe('launchExternal', () => {
  it('spawns flatpak with the kiosk args, detached', () => {
    const spawn = vi.fn();
    launchExternal(entry, 'linux', spawn);
    expect(spawn).toHaveBeenCalledOnce();
    const [exe, args, opts] = spawn.mock.calls[0];
    expect(exe).toBe('/usr/bin/flatpak');
    expect(args).toContain('--kiosk');
    expect(args).toContain('https://netflix.com');
    expect(opts).toMatchObject({ detached: true });
  });
  it('throws on darwin/win32', () => {
    expect(() => launchExternal(entry, 'darwin', vi.fn())).toThrow(NotImplementedError);
  });
  it('registers an error listener and unrefs when spawn returns a ChildProcess-like object', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    launchExternal(entry, 'linux', spawn);
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(child.unref).toHaveBeenCalledOnce();
  });
});
