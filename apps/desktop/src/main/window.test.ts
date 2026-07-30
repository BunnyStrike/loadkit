import { describe, expect, it } from 'vitest';
import { resolveWindowMode } from './window';

describe('resolveWindowMode', () => {
  it('is fullscreen by default', () => {
    expect(resolveWindowMode({})).toEqual({ fullscreen: true });
  });

  it('is windowed at 1280x800 when LOADKIT_WINDOWED is set', () => {
    expect(resolveWindowMode({ LOADKIT_WINDOWED: '1' })).toEqual({
      fullscreen: false,
      width: 1280,
      height: 800,
    });
  });
});
