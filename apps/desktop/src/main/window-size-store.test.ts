import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWindowSize, writeWindowSize } from './window-size-store';

describe('window-size-store', () => {
  let dir: string;

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'loadkit-window-size-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const write = (contents: string) => {
    mkdirSync(join(dir, 'loadkit'), { recursive: true });
    writeFileSync(join(dir, 'loadkit', 'window-size.json'), contents);
  };

  it('round-trips a size', () => {
    writeWindowSize(dir, { width: 1600, height: 1000 });
    expect(readWindowSize(dir)).toEqual({ width: 1600, height: 1000 });
  });

  it('rounds fractional sizes, which is what a HiDPI measurement gives back', () => {
    writeWindowSize(dir, { width: 1600.4, height: 999.6 });
    expect(readWindowSize(dir)).toEqual({ width: 1600, height: 1000 });
  });

  // null is "no opinion" — the caller falls back to the default size rather than to something
  // arbitrary, so every one of these is a soft landing rather than a throw.
  it('a fresh dir with no file → null', () => {
    expect(readWindowSize(dir)).toBeNull();
  });

  it('unparseable JSON → null', () => {
    write('{not json');
    expect(readWindowSize(dir)).toBeNull();
  });

  it('a file that is not an object → null', () => {
    write('42');
    expect(readWindowSize(dir)).toBeNull();
    write('null');
    expect(readWindowSize(dir)).toBeNull();
  });

  it('missing or non-numeric fields → null', () => {
    write(JSON.stringify({ width: 1600 }));
    expect(readWindowSize(dir)).toBeNull();
    write(JSON.stringify({ width: '1600', height: '1000' }));
    expect(readWindowSize(dir)).toBeNull();
  });

  // The window has a 960x640 minimum (WINDOWED_MODE in ./window.ts). A smaller saved value can
  // only be corruption or a hand edit, and restoring it would open a window below its own floor.
  it('a size under the window minimum → null', () => {
    write(JSON.stringify({ width: 400, height: 300 }));
    expect(readWindowSize(dir)).toBeNull();
  });

  // A machine whose displays changed since the write, or a garbage value: do not open a window
  // the user cannot reach the edges of.
  it('an absurd size → null', () => {
    write(JSON.stringify({ width: 99999, height: 99999 }));
    expect(readWindowSize(dir)).toBeNull();
  });

  it('NaN and Infinity → null', () => {
    write('{"width": null, "height": null}');
    expect(readWindowSize(dir)).toBeNull();
  });

  // A bogus in-memory value must not be persisted either, or one bad measurement poisons every
  // future launch until the user finds the file.
  it('refuses to write a size below the minimum', () => {
    writeWindowSize(dir, { width: 1600, height: 1000 });
    writeWindowSize(dir, { width: 10, height: 10 });
    expect(readWindowSize(dir)).toEqual({ width: 1600, height: 1000 });
  });

  it('never throws on an unwritable directory', () => {
    // A path under a regular file can't be created on any OS (ENOTDIR). Don't use /proc here:
    // on Linux, Node's recursive mkdir loops forever under /proc, which hung CI.
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, '');
    expect(() => writeWindowSize(join(blocker, 'nested'), { width: 1600, height: 1000 })).not.toThrow();
    expect(readWindowSize(join(blocker, 'nested'))).toBeNull();
  });
});
