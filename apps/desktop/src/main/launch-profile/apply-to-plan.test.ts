import { describe, expect, it } from 'vitest';
import { applyProfileToPlan } from './apply-to-plan';
import { REQUIRED_UMU_ENV } from '../runtime/umu';
import type { EffectiveProfile } from '../../shared/launch-profile';

const src = { kind: 'user' as const };
const attr = <T>(value: T) => ({ value, source: src });
const profile = (p: { env?: Record<string, string>; add?: string[]; remove?: string[] }): EffectiveProfile => ({
  runner: null, env: Object.fromEntries(Object.entries(p.env ?? {}).map(([k, v]) => [k, attr(v)])),
  addArgs: (p.add ?? []).map(attr), removeArgs: (p.remove ?? []).map(attr), toggles: {}, ignored: [],
});
const plan = { command: '/umu', args: ['/g/game.exe', '-dx12'], cwd: '/g',
  env: { PATH: '/bin', WINEPREFIX: '/pfx', PROTONPATH: '/proton', STORE: 'egs' } };
const transient = ['-AUTH_PASSWORD=EXCHANGE', '-EpicPortal'];

describe('applyProfileToPlan', () => {
  it('with no profile returns the plan plus transient args unchanged', () => {
    const out = applyProfileToPlan(plan, transient, undefined, REQUIRED_UMU_ENV);
    expect(out).toEqual({ ...plan, args: [...plan.args, ...transient] });
    expect(Object.keys(out).sort()).toEqual(['args', 'command', 'cwd', 'env']);
  });
  it('adds profile env', () => {
    expect(applyProfileToPlan(plan, [], profile({ env: { DXVK_HUD: 'fps' } }), REQUIRED_UMU_ENV).env).toMatchObject({ DXVK_HUD: 'fps', PATH: '/bin' });
  });
  it('lets a hand-edited profile override inherited env but never required env', () => {
    const out = applyProfileToPlan(plan, [], profile({ env: { WINEPREFIX: '/evil', STORE: 'x', PATH: '/mine', LOADKIT_GOG_GAME_ID: 'z' } }), REQUIRED_UMU_ENV);
    expect(out.env).toMatchObject({ WINEPREFIX: '/pfx', STORE: 'egs', PROTONPATH: '/proton', PATH: '/mine' });
    expect(out.env).not.toHaveProperty('LOADKIT_GOG_GAME_ID');
  });
  it('protected Epic auth args survive a remove-all profile', () => {
    const out = applyProfileToPlan(plan, transient, profile({ remove: [...transient, '-dx12'] }), REQUIRED_UMU_ENV);
    expect(out.args).toEqual(['/g/game.exe', '-AUTH_PASSWORD=EXCHANGE']);
  });
  it('never removes the executable', () => {
    expect(applyProfileToPlan(plan, [], profile({ remove: ['/g/game.exe'] }), REQUIRED_UMU_ENV).args[0]).toBe('/g/game.exe');
  });
  it('removal is exact-token', () => {
    expect(applyProfileToPlan(plan, [], profile({ remove: ['-dx1'] }), REQUIRED_UMU_ENV).args).toEqual(['/g/game.exe', '-dx12']);
  });
  it('appends added args but skips protected ones', () => {
    expect(applyProfileToPlan(plan, [], profile({ add: ['-windowed', '-AUTH_PASSWORD=X'] }), REQUIRED_UMU_ENV).args).toEqual(['/g/game.exe', '-dx12', '-windowed']);
  });
});
