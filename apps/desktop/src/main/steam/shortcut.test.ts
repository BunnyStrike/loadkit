import { describe, it, expect } from 'vitest';
import { buildShortcutEntry } from './shortcut';
import { shortcutId } from './appid';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

describe('buildShortcutEntry', () => {
  it('builds a valid Steam entry with the browser Exe/LaunchOptions and stable appid', () => {
    const e = buildShortcutEntry(entry, '/opt/Loadkit', 'linux');
    expect(e.AppName).toBe('Netflix');
    expect(e.Exe).toBe('/usr/bin/flatpak');           // from steamLaunchSpec
    expect(e.LaunchOptions).toContain('--kiosk');
    expect(e.LaunchOptions).toContain('https://netflix.com');
    expect(e.appid).toBe(shortcutId('/usr/bin/flatpak', 'Netflix')); // hashed from the ACTUAL Exe written
    expect(e.IsHidden).toBe(false);
    expect(e.AllowDesktopConfig).toBe(true);
  });
});
