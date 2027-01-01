/**
 * Per-game launch profile: layered settings (runner, env, args, toggles) from recipes and the user.
 * Pure and shared by main and renderer. It must not import main-process code or node builtins.
 */

export type LayerSource = { kind: 'user' } | { kind: 'recipe'; recipeId: string; journalKey: string; title?: string };

export interface ProfileLayer {
  source: LayerSource;
  runner?: string;
  /** null = unset the variable */
  env?: Record<string, string | null>;
  addArgs?: string[];
  removeArgs?: string[];
  toggles?: Record<string, boolean>;
  /** User layer only: the user confirmed choosing an older runner. */
  confirmedDowngrade?: boolean;
}

export interface LaunchProfile {
  installationId: string;
  layers: ProfileLayer[];
  lastRunBy?: { runner: string; order: number; at: string };
  /** Newest runner order that ever ran Proton over this installation's prefix (a runner switch prepares the prefix). Only rises. */
  prefixTouchedOrder?: number;
  /** Who made the last runner switch. Only a user's own choice falls back to the default build when removed; a reverted recipe leaves the install where it is. */
  lastSwitchBy?: 'user' | 'recipe';
}

export interface ToggleDef { id: string; label: string; env: Record<string, string>; requires?: string;
  /** On unless a layer turns it off. */ defaultOn?: true }

/** Proton's community fixes for a known Epic or GOG game. The runner service acts on it: it sets no variable of its own. */
export const COMMUNITY_FIXES = 'community-fixes';

export const TOGGLES: readonly ToggleDef[] = [
  { id: COMMUNITY_FIXES, label: 'Community Proton fixes', env: {}, defaultOn: true },
  { id: 'mangohud', label: 'MangoHud overlay', env: { MANGOHUD: '1' } },
  { id: 'fsr4-upgrade', label: 'FSR 4 upgrade', env: { PROTON_FSR4_UPGRADE: '1' }, requires: 'fsr4-upgrade' },
  { id: 'dxvk-hud-fps', label: 'DXVK FPS counter', env: { DXVK_HUD: 'fps' } },
];

export type Attributed<T> = { value: T; source: LayerSource | { kind: 'default' } };

export interface EffectiveProfile {
  /** null = the installation's current selection */
  runner: Attributed<string> | null;
  env: Record<string, Attributed<string>>;
  addArgs: Attributed<string>[];
  removeArgs: Attributed<string>[];
  toggles: Record<string, Attributed<boolean> & { supported: boolean }>;
  ignored: { where: string; reason: string }[];
}

export const communityFixesOn = (profile: EffectiveProfile | undefined): boolean => profile?.toggles[COMMUNITY_FIXES]?.value !== false;

export type LayerError = { field: string; message: string };

export const MAX_ENV_VARS = 64;
export const MAX_ENV_VALUE = 4096;
export const MAX_ARGS = 32;
export const MAX_ARG_LENGTH = 1024;
const MAX_RUNNER_LENGTH = 256;

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Copy of `credentialVariable` in src/main/runtime/environment.ts (shared code cannot import main). Keep in sync. */
export const CREDENTIAL_PATTERN = /(token|secret|password|credential|api.?key|private.?key|access.?key|auth|cookie)/i;
// `__EGL_*` / `__GLX_*` start with underscores so they already fail ENV_NAME; listed anyway so the intent survives a regex change.
const DENIED_PREFIXES = [
  'LD_', 'DYLD_', 'WINE', 'STEAM_COMPAT_', 'XDG_', 'UMU_', 'LOADKIT_', 'PYTHON',
  'VK_', '__EGL_', '__GLX_', 'LIBGL_', 'GST_', 'GIO_', 'PERL', 'RUBY', 'NODE_', 'GIT_', 'BASH_', 'MESA_LOADER', 'MALLOC_',
];
// MANGOHUD_CONFIG stays allowed for the user (their own machine) even though its `exec` key can run commands; that is why recipes cannot set it.
const DENIED_NAMES = new Set([
  'PATH', 'HOME', 'USER', 'SHELL', 'PROTONPATH', 'PROTON_REMOTE_DEBUG_CMD', 'GAMEID', 'STORE',
  'ENV', 'IFS', 'GCONV_PATH', 'LOCPATH', 'NLSPATH', 'TERMINFO', 'TZDIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'HOSTALIASES', 'RESOLV_HOST_CONF',
]);
const WINE_ALLOWED = new Set(['WINEDLLOVERRIDES']);
/**
 * Recipe layers (shipped content) may set ONLY these exact names, no prefixes. Anything the denylist rejects stays rejected.
 * Deliberately absent: MANGOHUD_CONFIG (its `exec` key runs commands), PROTON_REMOTE_DEBUG_CMD, and any *_PATH / *_FILE / *_DIR style variable.
 */
const RECIPE_ALLOWED_NAMES = new Set([
  'PROTON_FSR4_UPGRADE', 'PROTON_ENABLE_HDR', 'PROTON_ENABLE_WAYLAND', 'PROTON_USE_WINED3D', 'PROTON_NO_ESYNC', 'PROTON_NO_FSYNC', 'PROTON_NO_NTSYNC',
  'PROTON_HIDE_NVIDIA_GPU', 'PROTON_ENABLE_NVAPI', 'DXVK_HUD', 'DXVK_FRAME_RATE', 'DXVK_ASYNC', 'VKD3D_CONFIG', 'VKD3D_FEATURE_LEVEL',
  'DXIL_SPIRV_CONFIG', 'RADV_PERFTEST', 'WINEDLLOVERRIDES', 'MANGOHUD', 'ENABLE_GAMESCOPE_WSI',
]);
const PROTECTED_ARG_PREFIXES = ['-auth_login=', '-auth_password=', '-auth_type=', '-epicapp=', '-epicenv=', '-epicusername=', '-epicuserid=', '-epiclocale=', '-epicsandboxid=', '-epicovt='];

export function isDeniedEnvName(name: string): boolean {
  if (DENIED_NAMES.has(name)) return true;
  if (WINE_ALLOWED.has(name)) return false;
  if (DENIED_PREFIXES.some(prefix => name.startsWith(prefix))) return true;
  return name !== 'XAUTHORITY' && CREDENTIAL_PATTERN.test(name);
}

/** Recipe-tier check: on the allowlist AND not rejected by the denylist. */
export function isAllowedRecipeEnvName(name: string): boolean {
  if (!ENV_NAME.test(name) || isDeniedEnvName(name)) return false;
  return RECIPE_ALLOWED_NAMES.has(name);
}

export function isProtectedArg(arg: string): boolean {
  const lower = arg.toLowerCase();
  return PROTECTED_ARG_PREFIXES.some(prefix => lower.startsWith(prefix));
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function envNameProblem(name: string, source: LayerSource): string | null {
  if (!ENV_NAME.test(name)) return 'Variable names must be upper-case letters, digits and underscores, starting with a letter.';
  if (isDeniedEnvName(name)) return 'This variable is managed by Loadkit and cannot be set.';
  if (source.kind === 'recipe' && !isAllowedRecipeEnvName(name)) return 'Recipes may only set compatibility and overlay variables.';
  return null;
}
function envValueProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'Values must be text or null.';
  if (value.length > MAX_ENV_VALUE) return `Values are limited to ${MAX_ENV_VALUE} characters.`;
  if (value.includes('\0')) return 'Values cannot contain NUL characters.';
  return null;
}
function argProblem(arg: unknown): string | null {
  if (typeof arg !== 'string') return 'Arguments must be text.';
  if (arg.length > MAX_ARG_LENGTH) return `Arguments are limited to ${MAX_ARG_LENGTH} characters.`;
  if (arg.includes('\0')) return 'Arguments cannot contain NUL characters.';
  if (isProtectedArg(arg)) return 'This argument carries sign-in details managed by Loadkit and cannot be added or removed.';
  return null;
}
function runnerProblem(runner: unknown): string | null {
  if (typeof runner !== 'string' || runner.length === 0) return 'Runner must be a non-empty id.';
  if (runner.length > MAX_RUNNER_LENGTH || runner.includes('\0')) return 'Runner id is invalid.';
  return null;
}
function sourceProblem(source: unknown): string | null {
  if (!isObject(source)) return 'Layer source is missing.';
  if (source.kind === 'user') return null;
  if (source.kind === 'recipe' && typeof source.recipeId === 'string' && typeof source.journalKey === 'string') return null;
  return 'Layer source is invalid.';
}
const toggleIds = new Set(TOGGLES.map(t => t.id));

export function validateLayer(layer: ProfileLayer): LayerError[] {
  const errors: LayerError[] = [];
  const add = (field: string, message: string | null) => { if (message) errors.push({ field, message }); };
  if (!isObject(layer)) return [{ field: 'layer', message: 'Layer must be an object.' }];
  const sourceIssue = sourceProblem(layer.source);
  if (sourceIssue) return [{ field: 'source', message: sourceIssue }];
  const source = layer.source;
  if (layer.runner !== undefined) add('runner', runnerProblem(layer.runner));
  if (layer.confirmedDowngrade !== undefined) {
    if (source.kind !== 'user') add('confirmedDowngrade', 'Only the user layer can confirm a downgrade.');
    else if (typeof layer.confirmedDowngrade !== 'boolean') add('confirmedDowngrade', 'Must be true or false.');
  }
  if (layer.env !== undefined) {
    if (!isObject(layer.env)) add('env', 'Environment must be an object.');
    else {
      const entries = Object.entries(layer.env);
      if (entries.length > MAX_ENV_VARS) add('env', `At most ${MAX_ENV_VARS} variables per layer.`);
      for (const [name, value] of entries) {
        add(`env.${name}`, envNameProblem(name, source));
        if (value !== null) add(`env.${name}`, envValueProblem(value));
      }
    }
  }
  for (const key of ['addArgs', 'removeArgs'] as const) {
    const list: unknown = layer[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { add(key, 'Must be a list of text arguments.'); continue; }
    if (list.length > MAX_ARGS) add(key, `At most ${MAX_ARGS} arguments per list.`);
    list.forEach((arg, i) => add(`${key}[${i}]`, argProblem(arg)));
  }
  if (layer.toggles !== undefined) {
    if (!isObject(layer.toggles)) add('toggles', 'Toggles must be an object.');
    else for (const [id, on] of Object.entries(layer.toggles)) {
      if (!toggleIds.has(id)) add(`toggles.${id}`, 'Unknown toggle.');
      else if (typeof on !== 'boolean') add(`toggles.${id}`, 'Toggle values must be true or false.');
    }
  }
  return errors;
}

export function effectiveProfile(profile: LaunchProfile | null, capabilities: (runnerId: string | null) => readonly string[]): EffectiveProfile {
  const out: EffectiveProfile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
  if (!profile || !Array.isArray(profile.layers)) return out;
  const ignore = (where: string, reason: string) => out.ignored.push({ where, reason });
  const name = (layer: ProfileLayer, index: number) => layer.source.kind === 'user' ? `user layer ${index}` : `recipe ${(layer.source as { recipeId: string }).recipeId} (layer ${index})`;

  const recipes: { layer: ProfileLayer; index: number }[] = [];
  let userLayer: { layer: ProfileLayer; index: number } | null = null;
  profile.layers.forEach((layer, index) => {
    const issue = !isObject(layer) ? 'Layer must be an object.' : sourceProblem(layer.source);
    if (issue) { ignore(`layers[${index}]`, issue); return; }
    if (layer.source.kind === 'recipe') recipes.push({ layer, index });
    else if (userLayer) ignore(`layers[${index}]`, 'Only one user layer is allowed; extra user layers are ignored.');
    else userLayer = { layer, index };
  });
  const ordered = userLayer ? [...recipes, userLayer as { layer: ProfileLayer; index: number }] : recipes;

  // Pre-pass: the final valid runner decides toggle support.
  for (const { layer, index } of ordered) {
    if (layer.runner === undefined) continue;
    const problem = runnerProblem(layer.runner);
    if (problem) ignore(`${name(layer, index)}.runner`, problem);
    else out.runner = { value: layer.runner, source: layer.source };
  }
  const supported = (def: ToggleDef) => !def.requires || capabilities(out.runner?.value ?? null).includes(def.requires);

  const toggleOrigin = new Map<string, string>(); // env name -> toggle id that currently owns the value
  const added = new Map<string, LayerSource>();
  const removed = new Map<string, LayerSource>();
  for (const { layer, index } of ordered) {
    const where = name(layer, index);
    if (layer.confirmedDowngrade !== undefined) {
      if (layer.source.kind !== 'user') ignore(`${where}.confirmedDowngrade`, 'Only the user layer can confirm a downgrade.');
      else if (typeof layer.confirmedDowngrade !== 'boolean') ignore(`${where}.confirmedDowngrade`, 'Must be true or false.');
    }

    if (layer.toggles !== undefined) {
      if (!isObject(layer.toggles)) ignore(`${where}.toggles`, 'Toggles must be an object.');
      else for (const [id, on] of Object.entries(layer.toggles)) {
        const def = TOGGLES.find(t => t.id === id);
        if (!def) { ignore(`${where}.toggles.${id}`, 'Unknown toggle.'); continue; }
        if (typeof on !== 'boolean') { ignore(`${where}.toggles.${id}`, 'Toggle values must be true or false.'); continue; }
        const ok = supported(def);
        out.toggles[id] = { value: on, source: layer.source, supported: ok };
        for (const [envName, value] of Object.entries(def.env)) {
          if (on && ok) {
            if (envNameProblem(envName, layer.source)) { ignore(`${where}.toggles.${id}`, 'Toggle variable is not allowed here.'); continue; }
            out.env[envName] = { value, source: layer.source };
            toggleOrigin.set(envName, id);
          } else if (toggleOrigin.get(envName) === id) {
            // Turned off (or unsupported) later: undo only what this toggle set, never an explicit env.
            delete out.env[envName];
            toggleOrigin.delete(envName);
          }
        }
      }
    }

    if (layer.env !== undefined) {
      if (!isObject(layer.env)) ignore(`${where}.env`, 'Environment must be an object.');
      else Object.entries(layer.env).forEach(([envName, value], n) => {
        const problem = envNameProblem(envName, layer.source) ?? (value === null ? null : envValueProblem(value));
        if (problem) { ignore(`${where}.env.${envName}`, problem); return; }
        if (n >= MAX_ENV_VARS) { ignore(`${where}.env.${envName}`, `At most ${MAX_ENV_VARS} variables per layer.`); return; }
        toggleOrigin.delete(envName);
        if (value === null) delete out.env[envName];
        else out.env[envName] = { value: value as string, source: layer.source };
      });
    }

    const argList = (key: 'removeArgs' | 'addArgs') => {
      const list: unknown = layer[key];
      if (list === undefined) return [];
      if (!Array.isArray(list)) { ignore(`${where}.${key}`, 'Must be a list of text arguments.'); return []; }
      const accepted: string[] = [];
      list.forEach((arg, n) => {
        const problem = argProblem(arg);
        if (problem) ignore(`${where}.${key}[${n}]`, problem);
        else if (n >= MAX_ARGS) ignore(`${where}.${key}[${n}]`, `At most ${MAX_ARGS} arguments per list.`);
        else accepted.push(arg as string);
      });
      return accepted;
    };
    for (const arg of argList('removeArgs')) {
      added.delete(arg);
      if (!removed.has(arg)) removed.set(arg, layer.source);
    }
    for (const arg of argList('addArgs')) {
      removed.delete(arg);
      if (!added.has(arg)) added.set(arg, layer.source);
    }
  }
  out.addArgs = [...added].map(([value, source]) => ({ value, source }));
  out.removeArgs = [...removed].map(([value, source]) => ({ value, source }));
  return out;
}
