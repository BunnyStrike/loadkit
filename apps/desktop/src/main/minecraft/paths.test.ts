import { describe, expect, it } from 'vitest';
import { prismDataDir, prismInstancesDir } from './paths';

describe('prismDataDir', () => {
  // VERIFIED on this Mac 2026-08-10: the directory exists at exactly this path and contains
  // instances/, accounts.json, icons/.
  it('resolves the verified macOS/brew path', () => {
    expect(prismDataDir('darwin', '/Users/x', 'brew'))
      .toBe('/Users/x/Library/Application Support/PrismLauncher');
  });

  // Replace with the path Task 0b Step 2 actually observed. Do NOT ship the assumed value.
  it('resolves the flatpak path recorded in Task 0b', () => {
    expect(prismDataDir('linux', '/home/deck', 'flatpak'))
      .toBe('/home/deck/.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher');
  });

  it('refuses a platform/runner pairing that does not exist', () => {
    expect(() => prismDataDir('darwin', '/Users/x', 'flatpak')).toThrow(/flatpak/);
  });
});

describe('prismInstancesDir', () => {
  it('appends the instances subdirectory', () => {
    expect(prismInstancesDir('/data/PrismLauncher')).toBe('/data/PrismLauncher/instances');
  });
});
