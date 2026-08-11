import { describe, it, expect } from 'vitest';
import { clamp, centerScroll } from './focusScroll';

describe('clamp', () => {
  it('bounds a value to [min, max]', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
  });
});

describe('centerScroll', () => {
  it('scrolls so the node center lands on the band center', () => {
    // node center is 300px below the band center -> scroll forward by 300
    expect(centerScroll(0, 600, 300, 1000)).toBe(300);
  });
  it('accounts for the current offset (delta from where we already are)', () => {
    expect(centerScroll(100, 600, 300, 1000)).toBe(400);
  });
  it('clamps at the top so early rows do not over-scroll into empty space', () => {
    expect(centerScroll(0, 100, 300, 1000)).toBe(0); // would be -200
  });
  it('clamps at the bottom so late rows do not over-scroll past content', () => {
    expect(centerScroll(950, 600, 300, 1000)).toBe(1000); // would be 1250
  });
});
