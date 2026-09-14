import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBuildId, readInstalledBuildId } from './steam-build';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf-8');

describe('parseBuildId', () => {
  it('extracts buildid from a real-shaped manifest', () => {
    expect(parseBuildId(fixture('appmanifest_realistic.acf'))).toBe('17849321');
  });

  it('returns null when the manifest has no buildid field', () => {
    expect(parseBuildId(fixture('appmanifest_no_buildid.acf'))).toBeNull();
  });

  it('returns null on truncated/malformed input rather than throwing', () => {
    expect(parseBuildId(fixture('appmanifest_malformed.acf'))).toBeNull();
  });

  it('returns null for garbage that is not a manifest at all', () => {
    expect(parseBuildId('not a vdf')).toBeNull();
  });
});

describe('readInstalledBuildId', () => {
  it('reads the buildid for an installed app from the given steam root', () => {
    const deps = {
      readFile: (p: string) => {
        expect(p).toBe(join('/home/deck/.local/share/Steam', 'steamapps', 'appmanifest_1693980.acf'));
        return fixture('appmanifest_realistic.acf');
      },
    };
    expect(readInstalledBuildId('1693980', '/home/deck/.local/share/Steam', deps)).toBe('17849321');
  });

  it('returns null (never throws) when the manifest cannot be read at all', () => {
    const deps = { readFile: () => { throw new Error('ENOENT'); } };
    expect(readInstalledBuildId('999999', '/home/deck/.local/share/Steam', deps)).toBeNull();
  });

  it('returns null when the manifest is missing its buildid field', () => {
    const deps = { readFile: () => fixture('appmanifest_no_buildid.acf') };
    expect(readInstalledBuildId('1693980', '/home/deck/.local/share/Steam', deps)).toBeNull();
  });
});
