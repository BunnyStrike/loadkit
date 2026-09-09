import { describe, expect, it } from 'vitest';
import { buildTipContext } from './context';

const base = { appVersion: '0.1.37', platform: 'linux' as NodeJS.Platform, deviceClass: 'steam-machine' as never, launcher: 'steam', fullscreen: false };

describe('buildTipContext', () => {
  it('maps fullscreen to big-picture', () => {
    expect(buildTipContext({ ...base, fullscreen: true }).presentation).toBe('big-picture');
  });

  it('falls back to linux for an unrecognised platform', () => {
    expect(buildTipContext({ ...base, platform: 'freebsd' as NodeJS.Platform }).platform).toBe('linux');
  });

  it('emits exactly the five agreed keys and nothing else', () => {
    // The catalog REFUSES an unknown context key rather than dropping it, so an extra field
    // here would silently start rejecting every tip from the app.
    expect(Object.keys(buildTipContext(base)).sort()).toEqual(['appVersion', 'deviceClass', 'launcher', 'platform', 'presentation']);
  });
});
