import { describe, it, expect } from 'vitest';
import { parseFlatpakProgress, bytePercent } from './progress';

describe('parseFlatpakProgress', () => {
  it('extracts a percent from a flatpak progress line', () => {
    expect(parseFlatpakProgress('Installing 1/2… 45%')).toBe(45);
    expect(parseFlatpakProgress('[####----] 80%  ')).toBe(80);
  });
  it('returns null when no percent present', () => {
    expect(parseFlatpakProgress('Resolving dependencies')).toBeNull();
    expect(parseFlatpakProgress('')).toBeNull();
  });
  it('ignores out-of-range numbers', () => {
    expect(parseFlatpakProgress('error code 500%')).toBeNull(); // >100 rejected
  });
});
describe('bytePercent', () => {
  it('computes percent from received/total', () => {
    expect(bytePercent(50, 200)).toBe(25);
    expect(bytePercent(200, 200)).toBe(100);
  });
  it('caps at 100 and returns null for unknown/zero total', () => {
    expect(bytePercent(300, 200)).toBe(100);
    expect(bytePercent(10, 0)).toBeNull();
    expect(bytePercent(10, -1)).toBeNull();
  });
});
