import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { walk } from './walk';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loadkit-walk-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('walk', () => {
  it('returns [] for a directory that does not exist — no Steam is the normal case', () => {
    expect(walk(join(dir, 'nope'))).toEqual([]);
  });

  it('returns every FILE under a flat directory as an absolute path', () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    writeFileSync(join(dir, 'b.txt'), 'b');
    expect(walk(dir).sort()).toEqual([join(dir, 'a.txt'), join(dir, 'b.txt')]);
  });

  it('recurses into nested directories, matching the real librarycache shape', () => {
    mkdirSync(join(dir, '620', '25a5a16b'), { recursive: true });
    writeFileSync(join(dir, '620', 'header.jpg'), 'x');
    writeFileSync(join(dir, '620', '25a5a16b', 'library_600x900.jpg'), 'x');
    expect(walk(dir).sort()).toEqual([
      join(dir, '620', '25a5a16b', 'library_600x900.jpg'),
      join(dir, '620', 'header.jpg'),
    ]);
  });

  it('returns [] for an existing but empty directory', () => {
    expect(walk(dir)).toEqual([]);
  });

  it('does not follow a symlinked directory into an infinite loop or foreign tree', () => {
    const outside = mkdtempSync(join(tmpdir(), 'loadkit-walk-outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'x');
    symlinkSync(outside, join(dir, 'link'), 'dir');
    // Whatever it does, it must terminate and must not surface the linked-to file as if it
    // were part of this tree.
    expect(walk(dir)).toEqual([]);
    rmSync(outside, { recursive: true, force: true });
  });
});
