import { describe, expect, it } from 'vitest';
import { buildHeartbeat } from './heartbeat';

const base = { installId: 'id', appVersion: '0.1.24', platform: 'linux' as NodeJS.Platform, deviceClass: 'steam-machine' as const, fullscreen: true, cleanExit: true, lastUpdate: null, timezone: 'America/Chicago', locale: 'en-US' };

describe('buildHeartbeat', () => {
  it('maps every field and nothing else', () => {
    const hb = buildHeartbeat({ ...base, lastUpdate: { from: '0.1.23', to: '0.1.24', result: 'ok', at: 'x' } });
    expect(hb).toEqual({ installId: 'id', appVersion: '0.1.24', platform: 'linux', deviceClass: 'steam-machine', presentation: 'big-picture', cleanExit: true, lastUpdate: { from: '0.1.23', to: '0.1.24', result: 'ok' }, timezone: 'America/Chicago', locale: 'en-US' });
    expect(Object.keys(hb).sort()).toEqual(['appVersion', 'cleanExit', 'deviceClass', 'installId', 'lastUpdate', 'locale', 'platform', 'presentation', 'timezone']);
  });
  it('windowed → desktop; nulls pass through; unknown platform falls to linux', () => {
    const hb = buildHeartbeat({ ...base, fullscreen: false, cleanExit: null, platform: 'freebsd' as NodeJS.Platform });
    expect(hb.presentation).toBe('desktop');
    expect(hb.cleanExit).toBeNull();
    expect(hb.lastUpdate).toBeNull();
    expect(hb.platform).toBe('linux');
  });
  it('clamps a malformed timezone to UTC and a malformed locale to en', () => {
    const hb = buildHeartbeat({ ...base, timezone: '; DROP TABLE', locale: '!!!' });
    expect(hb.timezone).toBe('UTC');
    expect(hb.locale).toBe('en');
  });
  it('normalizes an underscore locale like en_US to en-US before validating', () => {
    const hb = buildHeartbeat({ ...base, locale: 'en_US' });
    expect(hb.locale).toBe('en-US');
  });
});
