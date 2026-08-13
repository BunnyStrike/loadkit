import { describe, it, expect } from 'vitest';
import { gameLaunchSpec } from './game-launch';

describe('gameLaunchSpec', () => {
  it('steam → steam://rungameid/<appId>', () => {
    expect(gameLaunchSpec({ store: 'steam', appId: '620' })).toEqual({ ok: true, url: 'steam://rungameid/620' });
  });
  it('epic → heroic deep link with legendary runner', () => {
    expect(gameLaunchSpec({ store: 'epic', appId: 'Fortnite' })).toEqual({ ok: true, url: 'heroic://launch?appName=Fortnite&runner=legendary' });
  });
  it('epic appName is URL-encoded', () => {
    const r = gameLaunchSpec({ store: 'epic', appId: 'a b&c' });
    expect(r).toEqual({ ok: true, url: 'heroic://launch?appName=a%20b%26c&runner=legendary' });
  });
  it('unknown store → coded unsupported, never throws', () => {
    expect(gameLaunchSpec({ store: 'gog' as never, appId: 'x' })).toEqual({ ok: false, reason: 'unsupported-store' });
  });
});
