import { describe, it, expect } from 'vitest';
import { crc32 } from 'crc';
import { preliminaryId, gridAppId, bigPictureAppId, shortcutId } from './appid';

describe('appid', () => {
  // Anchor: the `crc` package uses standard CRC-32 (crc32('a') === 0xE8B7BE43).
  it('uses standard CRC-32 (sanity anchor)', () => {
    expect(crc32('a')).toBe(0xe8b7be43);
  });
  it('preliminaryId is deterministic and sets the top bit', () => {
    const a = preliminaryId('exe', 'Netflix');
    const b = preliminaryId('exe', 'Netflix');
    expect(a).toBe(b);
    expect((a >> 63n) & 1n).toBe(1n); // top bit of the 64-bit id is set
  });
  it('gridAppId equals preliminaryId >> 32 as a string', () => {
    expect(gridAppId('exe', 'Netflix')).toBe(String(preliminaryId('exe', 'Netflix') >> 32n));
  });
  it('shortcutId is the signed-int32 reinterpretation of gridAppId (negative)', () => {
    const grid = BigInt(gridAppId('exe', 'Netflix'));
    expect(shortcutId('exe', 'Netflix')).toBe(Number(grid - 0x100000000n));
    expect(shortcutId('exe', 'Netflix')).toBeLessThan(0);
  });
  it('bigPictureAppId is the full 64-bit preliminary id', () => {
    expect(bigPictureAppId('exe', 'Netflix')).toBe(String(preliminaryId('exe', 'Netflix')));
  });
  it('different (exe,name) produce different ids', () => {
    expect(gridAppId('exe', 'Netflix')).not.toBe(gridAppId('exe', 'Hulu'));
  });
});
