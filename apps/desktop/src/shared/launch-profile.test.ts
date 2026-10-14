import { describe, expect, it } from 'vitest';
import { effectiveProfile, isDeniedEnvName, isProtectedArg, profileHash, validateLayer, type LaunchProfile, type ProfileLayer } from './launch-profile';

const recipe = (id: string, rest: Partial<ProfileLayer> = {}): ProfileLayer => ({ source: { kind: 'recipe', recipeId: id, journalKey: `${id}:1` }, ...rest });
const user = (rest: Partial<ProfileLayer> = {}): ProfileLayer => ({ source: { kind: 'user' }, ...rest });
const profile = (...layers: ProfileLayer[]): LaunchProfile => ({ installationId: 'inst', layers });
const none = () => [] as readonly string[];

describe('effectiveProfile', () => {
  it('returns an empty profile with a null runner when there is no profile', () => {
    const eff = effectiveProfile(null, none);
    expect(eff).toEqual({ runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] });
  });
  it('lets the user layer override recipe env and attributes the winner', () => {
    const eff = effectiveProfile(profile(recipe('r1', { env: { FOO: 'a', BAR: 'x' } }), user({ env: { FOO: 'b' } })), none);
    expect(eff.env.FOO).toEqual({ value: 'b', source: { kind: 'user' } });
    expect(eff.env.BAR.source).toMatchObject({ kind: 'recipe', recipeId: 'r1' });
  });
  it('removes a recipe variable when the user layer sets it to null', () => {
    const eff = effectiveProfile(profile(recipe('r1', { env: { FOO: 'a' } }), user({ env: { FOO: null } })), none);
    expect(eff.env).not.toHaveProperty('FOO');
  });
  it('marks fsr4-upgrade unsupported and sets no env when the runner lacks the capability', () => {
    const eff = effectiveProfile(profile(user({ runner: 'old', toggles: { 'fsr4-upgrade': true } })), id => (id === 'new' ? ['fsr4-upgrade'] : []));
    expect(eff.toggles['fsr4-upgrade']).toMatchObject({ value: true, supported: false });
    expect(eff.env).not.toHaveProperty('PROTON_FSR4_UPGRADE');
  });
  it('sets PROTON_FSR4_UPGRADE=1 when the final runner has the capability', () => {
    const caps = (id: string | null) => (id === 'new' ? ['fsr4-upgrade'] : []);
    // runner comes from a later layer than the toggle: capability is checked against the final runner
    const eff = effectiveProfile(profile(recipe('r1', { toggles: { 'fsr4-upgrade': true } }), user({ runner: 'new' })), caps);
    expect(eff.toggles['fsr4-upgrade']).toMatchObject({ value: true, supported: true });
    expect(eff.env.PROTON_FSR4_UPGRADE.value).toBe('1');
  });
  it('lets explicit env in a later layer beat an earlier layer toggle', () => {
    const eff = effectiveProfile(profile(recipe('r1', { toggles: { mangohud: true } }), user({ env: { MANGOHUD: '0' } })), none);
    expect(eff.env.MANGOHUD).toEqual({ value: '0', source: { kind: 'user' } });
  });
  it('dedupes addArgs with the first source winning', () => {
    const eff = effectiveProfile(profile(recipe('r1', { addArgs: ['-a', '-b'] }), user({ addArgs: ['-b', '-c'] })), none);
    expect(eff.addArgs.map(a => a.value)).toEqual(['-a', '-b', '-c']);
    expect(eff.addArgs[1].source).toMatchObject({ kind: 'recipe' });
  });
  it('unions removeArgs across layers', () => {
    const eff = effectiveProfile(profile(recipe('r1', { removeArgs: ['-x'] }), user({ removeArgs: ['-y'] })), none);
    expect(eff.removeArgs.map(a => a.value).sort()).toEqual(['-x', '-y']);
  });
  it('lets a later layer re-add an arg an earlier layer removed', () => {
    const eff = effectiveProfile(profile(recipe('r1', { removeArgs: ['-x'] }), user({ addArgs: ['-x'] })), none);
    expect(eff.addArgs.map(a => a.value)).toEqual(['-x']);
    expect(eff.removeArgs.map(a => a.value)).not.toContain('-x');
  });
  it('skips invalid hand-edited entries and lists them as ignored', () => {
    const eff = effectiveProfile(profile(user({ env: { LD_PRELOAD: '/x', GOOD: '1' }, addArgs: ['-AUTH_PASSWORD=x', '-ok'] })), none);
    expect(eff.env).toHaveProperty('GOOD');
    expect(eff.env).not.toHaveProperty('LD_PRELOAD');
    expect(eff.addArgs.map(a => a.value)).toEqual(['-ok']);
    expect(eff.ignored.length).toBe(2);
    expect(eff.ignored[0].reason).toBeTruthy();
  });
});

describe('validateLayer', () => {
  const bad = ['LD_PRELOAD', 'WINEPREFIX', 'PROTONPATH', 'STEAM_COMPAT_DATA_PATH', 'XDG_DATA_HOME', 'UMU_ID', 'GAMEID', 'LOADKIT_X', 'PYTHONPATH', 'MY_TOKEN', 'lowercase'];
  for (const name of bad) it(`rejects env name ${name}`, () => {
    expect(validateLayer(user({ env: { [name]: '1' } })).length).toBeGreaterThan(0);
  });
  it('rejects a 4097-char value', () => expect(validateLayer(user({ env: { A: 'x'.repeat(4097) } })).length).toBeGreaterThan(0));
  it('accepts a 4096-char value', () => expect(validateLayer(user({ env: { A: 'x'.repeat(4096) } }))).toEqual([]));
  it('rejects NUL in a value', () => expect(validateLayer(user({ env: { A: 'a\0b' } })).length).toBeGreaterThan(0));
  it('rejects 65 vars', () => {
    const env = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`V${i}`, '1']));
    expect(validateLayer(user({ env })).length).toBeGreaterThan(0);
  });
  it('rejects 33 args', () => expect(validateLayer(user({ addArgs: Array.from({ length: 33 }, (_, i) => `-a${i}`) })).length).toBeGreaterThan(0));
  it('rejects a 1025-char arg', () => expect(validateLayer(user({ addArgs: ['-' + 'x'.repeat(1024)] })).length).toBeGreaterThan(0));
  it('rejects protected args in addArgs and removeArgs', () => {
    expect(validateLayer(user({ addArgs: ['-AUTH_PASSWORD=x'] })).length).toBeGreaterThan(0);
    expect(validateLayer(user({ removeArgs: ['-AUTH_PASSWORD=x'] })).length).toBeGreaterThan(0);
  });
  it('accepts allowed names and removing -EpicPortal', () => {
    expect(validateLayer(user({ env: { WINEDLLOVERRIDES: 'a=n', MANGOHUD: '1', PROTON_FSR4_UPGRADE: '1' }, removeArgs: ['-EpicPortal'] }))).toEqual([]);
  });
  it('rejects confirmedDowngrade on a recipe layer but accepts it on the user layer', () => {
    expect(validateLayer(recipe('r', { confirmedDowngrade: true })).length).toBeGreaterThan(0);
    expect(validateLayer(user({ confirmedDowngrade: true }))).toEqual([]);
  });
  it('exposes the predicates', () => {
    expect(isProtectedArg('-epicapp=Foo')).toBe(true);
    expect(isProtectedArg('-EpicPortal')).toBe(false);
    expect(isDeniedEnvName('WINEDLLOVERRIDES')).toBe(false);
    expect(isDeniedEnvName('WINEDEBUG')).toBe(true);
  });
});

describe('profileHash', () => {
  it('is stable across key order and changes with values', () => {
    const a = effectiveProfile(profile(user({ env: { A: '1', B: '2' } })), none);
    const b = effectiveProfile(profile(user({ env: { B: '2', A: '1' } })), none);
    const c = effectiveProfile(profile(user({ env: { A: '1', B: '3' } })), none);
    expect(profileHash(a)).toBe(profileHash(b));
    expect(profileHash(a)).not.toBe(profileHash(c));
    expect(profileHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('profileHash sha256', () => {
  it('matches node crypto', async () => {
    const { createHash } = await import('node:crypto');
    const eff = effectiveProfile(profile(user({ runner: 'r', env: { A: 'é☃'.repeat(40) }, addArgs: ['-x'] })), none);
    const canonical = JSON.stringify({ runner: 'r', env: { A: 'é☃'.repeat(40) }, addArgs: ['-x'], removeArgs: [] });
    expect(profileHash(eff)).toBe(createHash('sha256').update(canonical).digest('hex'));
  });
});
