import { describe, expect, it } from 'vitest';
import { formatLastPlayed } from './lastPlayed';

const NOW = new Date('2026-09-22T18:00:00');

describe('formatLastPlayed', () => {
  it('reads recent launches in minutes and hours', () => {
    expect(formatLastPlayed('2026-09-22T17:59:30', NOW)).toBe('Just now');
    expect(formatLastPlayed('2026-09-22T17:20:00', NOW)).toBe('40 min ago');
    expect(formatLastPlayed('2026-09-22T16:00:00', NOW)).toBe('2 h ago');
  });

  it('says Yesterday, then falls back to a short date', () => {
    expect(formatLastPlayed('2026-09-21T09:00:00', NOW)).toBe('Yesterday');
    expect(formatLastPlayed('2026-09-19T09:00:00', NOW)).toMatch(/Sep/);
  });

  it('shows nothing for a timestamp it cannot read', () => {
    expect(formatLastPlayed('not a date', NOW)).toBeNull();
  });
});
