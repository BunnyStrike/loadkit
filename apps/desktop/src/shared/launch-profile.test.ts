import { describe, expect, it } from 'vitest';
import { effectiveProfile, isAllowedRecipeEnvName, isDeniedEnvName, isProtectedArg, validateLayer, type LaunchProfile, type ProfileLayer } from './launch-profile';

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
    const eff = effectiveProfile(profile(recipe('r1', { env: { PROTON_FOO: 'a', PROTON_BAR: 'x' } }), user({ env: { PROTON_FOO: 'b' } })), none);
    expect(eff.env.PROTON_FOO).toEqual({ value: 'b', source: { kind: 'user' } });
    expect(eff.env.PROTON_BAR.source).toMatchObject({ kind: 'recipe', recipeId: 'r1' });
  });
  it('removes a recipe variable when the user layer sets it to null', () => {
    const eff = effectiveProfile(profile(recipe('r1', { env: { PROTON_FOO: 'a' } }), user({ env: { PROTON_FOO: null } })), none);
    expect(eff.env).not.toHaveProperty('PROTON_FOO');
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
  const bad = ['LD_PRELOAD', 'WINEPREFIX', 'PROTONPATH', 'STEAM_COMPAT_DATA_PATH', 'XDG_DATA_HOME', 'UMU_ID', 'GAMEID', 'LOADKIT_X', 'PYTHONPATH', 'MY_TOKEN', 'lowercase',
    'PROTON_REMOTE_DEBUG_CMD', 'VK_LAYER_PATH', 'BASH_ENV', 'NODE_OPTIONS', 'GIT_DIR', 'LIBGL_DRIVERS_PATH', 'GCONV_PATH', 'SSL_CERT_FILE', 'IFS', 'MALLOC_CONF', '__EGL_VENDOR_LIBRARY_DIRS'];
  for (const name of bad) it(`rejects user env name ${name}`, () => {
    expect(validateLayer(user({ env: { [name]: '1' } })).map(e => e.field)).toContain(`env.${name}`);
  });
  it('accepts an ordinary user variable and MANGOHUD_CONFIG', () => expect(validateLayer(user({ env: { MY_SETTING: '1', MANGOHUD_CONFIG: 'fps' } }))).toEqual([]));
  for (const name of ['VK_ICD_FILENAMES', 'GCONV_PATH', 'SOMETHING_ELSE', 'LD_PRELOAD', 'PROTON_TOKEN', 'PROTON_REMOTE_DEBUG_CMD', 'PROTON_LOG_DIR', 'DXVK_CONFIG_FILE', 'MANGOHUD_CONFIG', 'VKD3D_SHADER_CACHE_PATH'])
    it(`rejects recipe env name ${name}`, () => {
      expect(validateLayer(recipe('r', { env: { [name]: '1' } })).map(e => e.field)).toContain(`env.${name}`);
    });
  for (const name of ['PROTON_FSR4_UPGRADE', 'PROTON_ENABLE_HDR', 'PROTON_ENABLE_WAYLAND', 'PROTON_USE_WINED3D', 'PROTON_NO_ESYNC', 'PROTON_NO_FSYNC', 'PROTON_NO_NTSYNC', 'PROTON_HIDE_NVIDIA_GPU', 'PROTON_ENABLE_NVAPI', 'DXVK_HUD', 'DXVK_FRAME_RATE', 'DXVK_ASYNC', 'VKD3D_CONFIG', 'VKD3D_FEATURE_LEVEL', 'DXIL_SPIRV_CONFIG', 'RADV_PERFTEST', 'WINEDLLOVERRIDES', 'MANGOHUD', 'ENABLE_GAMESCOPE_WSI'])
    it(`accepts recipe env name ${name}`, () => {
      expect(validateLayer(recipe('r', { env: { [name]: '1' } }))).toEqual([]);
      expect(isAllowedRecipeEnvName(name)).toBe(true);
    });
  it('rejects a 4097-char value', () => expect(validateLayer(user({ env: { A: 'x'.repeat(4097) } })).map(e => e.field)).toContain('env.A'));
  it('accepts a 4096-char value', () => expect(validateLayer(user({ env: { A: 'x'.repeat(4096) } }))).toEqual([]));
  it('rejects NUL in a value', () => expect(validateLayer(user({ env: { A: 'a\0b' } })).map(e => e.field)).toContain('env.A'));
  it('rejects 65 vars', () => {
    const env = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`V${i}`, '1']));
    expect(validateLayer(user({ env })).map(e => e.field)).toContain('env');
  });
  it('rejects 33 args', () => expect(validateLayer(user({ addArgs: Array.from({ length: 33 }, (_, i) => `-a${i}`) })).map(e => e.field)).toContain('addArgs'));
  it('rejects a 1025-char arg', () => expect(validateLayer(user({ addArgs: ['-' + 'x'.repeat(1024)] })).map(e => e.field)).toContain('addArgs[0]'));
  it('rejects protected args in addArgs and removeArgs', () => {
    expect(validateLayer(user({ addArgs: ['-AUTH_PASSWORD=x'] })).map(e => e.field)).toEqual(['addArgs[0]']);
    expect(validateLayer(user({ removeArgs: ['-AUTH_PASSWORD=x'] })).map(e => e.field)).toEqual(['removeArgs[0]']);
  });
  it('accepts allowed names and removing -EpicPortal', () => {
    expect(validateLayer(user({ env: { WINEDLLOVERRIDES: 'a=n', MANGOHUD: '1', PROTON_FSR4_UPGRADE: '1' }, removeArgs: ['-EpicPortal'] }))).toEqual([]);
  });
  it('rejects confirmedDowngrade on a recipe layer but accepts it on the user layer', () => {
    expect(validateLayer(recipe('r', { confirmedDowngrade: true })).map(e => e.field)).toEqual(['confirmedDowngrade']);
    expect(validateLayer(user({ confirmedDowngrade: true }))).toEqual([]);
  });
  it('exposes the predicates', () => {
    expect(isProtectedArg('-epicapp=Foo')).toBe(true);
    expect(isProtectedArg('-EpicPortal')).toBe(false);
    expect(isDeniedEnvName('WINEDLLOVERRIDES')).toBe(false);
    expect(isDeniedEnvName('WINEDEBUG')).toBe(true);
  });
  it('rejects malformed shapes without throwing', () => {
    const f = (l: unknown) => validateLayer(l as ProfileLayer).map(e => e.field);
    expect(f(user({ addArgs: '-x' as never }))).toEqual(['addArgs']);
    expect(f(user({ env: [] as never }))).toEqual(['env']);
    expect(f(user({ toggles: [] as never }))).toEqual(['toggles']);
    expect(f({})).toEqual(['source']);
    expect(f(null)).toEqual(['layer']);
    expect(f(user({ toggles: { mangohud: 'yes' as never } }))).toEqual(['toggles.mangohud']);
    expect(f(user({ toggles: { nope: true } }))).toEqual(['toggles.nope']);
  });
});

describe('effectiveProfile hardening', () => {
  it('lets a later layer turn off an earlier toggle and removes its env', () => {
    const eff = effectiveProfile(profile(recipe('r1', { toggles: { mangohud: true } }), user({ toggles: { mangohud: false } })), none);
    expect(eff.toggles.mangohud.value).toBe(false);
    expect(eff.env).not.toHaveProperty('MANGOHUD');
  });
  it('removes the toggle value when off, even over an earlier explicit value it overwrote', () => {
    const eff = effectiveProfile(profile(recipe('r1', { env: { MANGOHUD: '2' } }), recipe('r2', { toggles: { mangohud: true } }), user({ toggles: { mangohud: false } })), none);
    expect(eff.env).not.toHaveProperty('MANGOHUD');
  });
  it('keeps an explicit env set after the toggle when the toggle is turned off later', () => {
    const eff = effectiveProfile(profile(recipe('r1', { toggles: { mangohud: true } }), recipe('r2', { env: { MANGOHUD: '2' } }), user({ toggles: { mangohud: false } })), none);
    expect(eff.env.MANGOHUD.value).toBe('2');
  });
  it('removes toggle env when the toggle is on but unsupported by the final runner', () => {
    const caps = (id: string | null) => (id === 'new' ? ['fsr4-upgrade'] : []);
    const eff = effectiveProfile(profile(recipe('r1', { runner: 'new', toggles: { 'fsr4-upgrade': true } }), user({ runner: 'old' })), caps);
    expect(eff.env).not.toHaveProperty('PROTON_FSR4_UPGRADE');
  });
  it('drops toggle env when a later layer switches to a runner lacking the capability', () => {
    const caps = (id: string | null) => (id === 'new' ? ['fsr4-upgrade'] : []);
    const eff = effectiveProfile(profile(recipe('r1', { runner: 'new', toggles: { 'fsr4-upgrade': true } }), recipe('r2', { runner: 'old' })), caps);
    expect(eff.runner?.value).toBe('old');
    expect(eff.toggles['fsr4-upgrade']).toMatchObject({ value: true, supported: false });
    expect(eff.env).not.toHaveProperty('PROTON_FSR4_UPGRADE');
  });
  it('ignores malformed layers without throwing', () => {
    const bad = { installationId: 'i', layers: [
      { source: { kind: 'user' }, addArgs: '-x', env: [], toggles: { mangohud: 'yes' } },
      { env: { A: '1' } },
      null,
    ] } as unknown as LaunchProfile;
    const eff = effectiveProfile(bad, none);
    expect(eff.addArgs).toEqual([]);
    expect(eff.ignored.map(i => i.where)).toEqual(expect.arrayContaining(['layers[1]', 'layers[2]', 'user layer 0.addArgs', 'user layer 0.env', 'user layer 0.toggles.mangohud']));
  });
  it('reports extra user layers and uses original layer indexes', () => {
    const eff = effectiveProfile(profile(recipe('r1'), user({ env: { A: '1' } }), user({ env: { B: '1' } }), recipe('r2', { env: { LD_PRELOAD: 'x' } })), none);
    expect(eff.env).toHaveProperty('A');
    expect(eff.env).not.toHaveProperty('B');
    expect(eff.ignored.map(i => i.where)).toEqual(expect.arrayContaining(['layers[2]', 'recipe r2 (layer 3).env.LD_PRELOAD']));
  });
  it('applies recipe allowlist in the merge', () => {
    const eff = effectiveProfile(profile(recipe('r1', { env: { VK_ICD_FILENAMES: '/x', PROTON_ENABLE_HDR: '1' } })), none);
    expect(eff.env).toHaveProperty('PROTON_ENABLE_HDR');
    expect(eff.env).not.toHaveProperty('VK_ICD_FILENAMES');
    expect(eff.ignored).toHaveLength(1);
  });
  it('ignores entries past the count limits and reports them', () => {
    const env = Object.fromEntries(Array.from({ length: 66 }, (_, i) => [`V${i}`, '1']));
    const eff = effectiveProfile(profile(user({ env, addArgs: Array.from({ length: 34 }, (_, i) => `-a${i}`) })), none);
    expect(Object.keys(eff.env)).toHaveLength(64);
    expect(eff.addArgs).toHaveLength(32);
    expect(eff.ignored).toHaveLength(4);
  });
});
