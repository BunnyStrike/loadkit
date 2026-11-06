import { describe, it, expect } from 'vitest';
import { envWithSteamInputModule, shouldOpenSteamKeyboard, takeSteamInputModule } from './steam-input-module';

describe('takeSteamInputModule', () => {
  it('takes Steam\'s module, whatever its case', () => {
    const env: NodeJS.ProcessEnv = { GTK_IM_MODULE: 'Steam', PATH: '/bin' };
    expect(takeSteamInputModule(env)).toBe('Steam');
    expect(env).toEqual({ PATH: '/bin' });
  });
  it('leaves any other module alone', () => {
    const env: NodeJS.ProcessEnv = { GTK_IM_MODULE: 'ibus' };
    expect(takeSteamInputModule(env)).toBeNull();
    expect(env['GTK_IM_MODULE']).toBe('ibus');
  });
  it('does nothing when there is none', () => {
    expect(takeSteamInputModule({})).toBeNull();
  });
});

describe('envWithSteamInputModule', () => {
  it('gives a child the module back without touching our own env', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    expect(envWithSteamInputModule(env, 'Steam')).toEqual({ PATH: '/bin', GTK_IM_MODULE: 'Steam' });
    expect(env).toEqual({ PATH: '/bin' });
  });
  it('passes the env through when nothing was taken', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    expect(envWithSteamInputModule(env, null)).toBe(env);
  });
});

describe('shouldOpenSteamKeyboard', () => {
  it('needs Steam\'s session and a Steam pad', () => {
    expect(shouldOpenSteamKeyboard({ module: 'Steam', steamPadOpen: true })).toBe(true);
    expect(shouldOpenSteamKeyboard({ module: 'Steam', steamPadOpen: false })).toBe(false);
    expect(shouldOpenSteamKeyboard({ module: null, steamPadOpen: true })).toBe(false);
  });
});
