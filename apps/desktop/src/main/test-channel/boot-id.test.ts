// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOOT_ID_FILE, currentBootId, flagState } from './boot-id';

let dir: string;
let flag: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loadkit-boot-'));
  flag = join(dir, 'test-channel');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('currentBootId', () => {
  it('reads the kernel\'s boot id, trimmed', () => {
    expect(BOOT_ID_FILE).toBe('/proc/sys/kernel/random/boot_id');
    const read = vi.fn(() => '6c1f8a3e-0b1d-4c64-8a3f-1d2e3f4a5b6c\n');
    expect(currentBootId(read)).toBe('6c1f8a3e-0b1d-4c64-8a3f-1d2e3f4a5b6c');
    expect(read).toHaveBeenCalledWith(BOOT_ID_FILE);
  });

  it('is null when it cannot be read or is empty (a platform without it): nothing then matches', () => {
    expect(currentBootId(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); })).toBeNull();
    expect(currentBootId(() => '  \n')).toBeNull();
  });
});

describe('flagState', () => {
  const boot = () => 'boot-A';

  it('absent: no file. It costs one failed read and never asks for the boot id', () => {
    const bootId = vi.fn(boot);
    expect(flagState(flag, { bootId })).toBe('absent');
    expect(bootId).not.toHaveBeenCalled();
  });

  it('current: the file holds this boot\'s id (a trailing newline is fine)', () => {
    writeFileSync(flag, 'boot-A\n');
    expect(flagState(flag, { bootId: boot })).toBe('current');
  });

  it('stale: another boot\'s id, an empty file, or anything that is not the id', () => {
    for (const content of ['boot-B', '', '\n', 'boot-A and more']) {
      writeFileSync(flag, content);
      expect(flagState(flag, { bootId: boot })).toBe('stale');
    }
  });

  it('stale: a file that cannot be read, and a boot id that cannot be known', () => {
    writeFileSync(flag, 'boot-A');
    expect(flagState(flag, { bootId: () => null })).toBe('stale');
    expect(flagState(flag, { bootId: boot, readFile: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } })).toBe('stale');
  });
});
