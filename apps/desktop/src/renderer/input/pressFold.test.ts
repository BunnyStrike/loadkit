import { describe, it, expect } from 'vitest';
import { createPressFolder } from './pressFold';

describe('createPressFolder', () => {
  it('folds the twin of a press from the other source', () => {
    const fold = createPressFolder();
    expect(fold('down', 'evdev', 0)).toBe('acted');
    expect(fold('down', 'chromium', 1)).toBe('folded');
  });

  it('acts once per repeat of a held direction, even when the two sources drift apart', () => {
    // Steam Machine, 2026-11-10: each source repeats on its own clock, and Chromium fell 50-90 ms behind evdev.
    const fold = createPressFolder();
    const acted: number[] = [];
    let t = 0;
    for (const lag of [1, 1, 22, 50, 29, 31, 3, 38, 69, 46, 50, 25, 55, 85, 63, 66]) {
      if (fold('down', 'evdev', t) === 'acted') acted.push(t);
      if (fold('down', 'chromium', t + lag) === 'acted') acted.push(t + lag);
      t += 120;
    }
    expect(acted).toHaveLength(16);
  });

  it('keeps whichever source acted first for the whole hold', () => {
    const fold = createPressFolder();
    expect(fold('down', 'chromium', 0)).toBe('acted');
    expect(fold('down', 'evdev', 30)).toBe('folded');
    expect(fold('down', 'chromium', 120)).toBe('acted');
    expect(fold('down', 'evdev', 160)).toBe('folded');
  });

  it('acts on every one of fast presses from one source', () => {
    const fold = createPressFolder();
    for (let t = 0; t < 600; t += 60) expect(fold('confirm', 'evdev', t)).toBe('acted');
  });

  it('lets the other source act once the first has been quiet for a while', () => {
    const fold = createPressFolder();
    expect(fold('down', 'evdev', 0)).toBe('acted');
    expect(fold('down', 'chromium', 400)).toBe('acted');
  });

  it('keeps each intent apart', () => {
    const fold = createPressFolder();
    expect(fold('down', 'evdev', 0)).toBe('acted');
    expect(fold('up', 'chromium', 1)).toBe('acted');
  });
});
