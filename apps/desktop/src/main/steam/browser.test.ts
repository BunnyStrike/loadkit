import { describe, it, expect, vi } from 'vitest';
import { detectChromeFlatpak, installChromeFlatpak } from './browser';

describe('browser', () => {
  it('detect true when flatpak info exits 0', () => {
    expect(detectChromeFlatpak(() => ({ status: 0 }))).toBe(true);
  });
  it('detect false when flatpak info exits nonzero', () => {
    expect(detectChromeFlatpak(() => ({ status: 1 }))).toBe(false);
  });
  it('install runs flatpak install then the udev override', () => {
    const calls: string[][] = [];
    const run = vi.fn((cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { status: 0 }; });
    const r = installChromeFlatpak(run);
    expect(r.ok).toBe(true);
    expect(calls[0]).toEqual(['flatpak', 'install', '--user', '-y', 'flathub', 'com.google.Chrome']);
    expect(calls[1]).toEqual(['flatpak', 'override', '--user', '--filesystem=/run/udev:ro', 'com.google.Chrome']);
  });
  it('install returns ok:false with error when install exits nonzero (no override attempted)', () => {
    const calls: string[][] = [];
    const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { status: 1 }; };
    const r = installChromeFlatpak(run);
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
    expect(calls).toHaveLength(1); // did not run override after a failed install
  });
});
