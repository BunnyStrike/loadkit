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
}

export interface ToggleDef { id: string; label: string; env: Record<string, string>; requires?: string }

export const TOGGLES: readonly ToggleDef[] = [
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

export type LayerError = { field: string; message: string };

export const MAX_ENV_VARS = 64;
export const MAX_ENV_VALUE = 4096;
export const MAX_ARGS = 32;
export const MAX_ARG_LENGTH = 1024;
const MAX_RUNNER_LENGTH = 256;

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Copy of `credentialVariable` in src/main/runtime/environment.ts (shared code cannot import main). Keep in sync. */
const CREDENTIAL_PATTERN = /(token|secret|password|credential|api.?key|private.?key|access.?key|auth|cookie)/i;
const DENIED_PREFIXES = ['LD_', 'DYLD_', 'WINE', 'STEAM_COMPAT_', 'XDG_', 'UMU_', 'LOADKIT_', 'PYTHON'];
const DENIED_NAMES = new Set(['PATH', 'HOME', 'USER', 'SHELL', 'PROTONPATH', 'GAMEID', 'STORE']);
const WINE_ALLOWED = new Set(['WINEDLLOVERRIDES']);
const PROTECTED_ARG_PREFIXES = ['-auth_login=', '-auth_password=', '-auth_type=', '-epicapp=', '-epicenv=', '-epicusername=', '-epicuserid=', '-epiclocale=', '-epicsandboxid=', '-epicovt='];

export function isDeniedEnvName(name: string): boolean {
  if (DENIED_NAMES.has(name)) return true;
  if (WINE_ALLOWED.has(name)) return false;
  if (DENIED_PREFIXES.some(prefix => name.startsWith(prefix))) return true;
  return name !== 'XAUTHORITY' && CREDENTIAL_PATTERN.test(name);
}

export function isProtectedArg(arg: string): boolean {
  const lower = arg.toLowerCase();
  return PROTECTED_ARG_PREFIXES.some(prefix => lower.startsWith(prefix));
}

function envNameProblem(name: string): string | null {
  if (!ENV_NAME.test(name)) return 'Variable names must be upper-case letters, digits and underscores, starting with a letter.';
  if (isDeniedEnvName(name)) return 'This variable is managed by Loadkit and cannot be set.';
  return null;
}
function envValueProblem(value: string): string | null {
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
const toggleIds = new Set(TOGGLES.map(t => t.id));

export function validateLayer(layer: ProfileLayer): LayerError[] {
  const errors: LayerError[] = [];
  const add = (field: string, message: string | null) => { if (message) errors.push({ field, message }); };
  if (layer.runner !== undefined) add('runner', runnerProblem(layer.runner));
  if (layer.confirmedDowngrade !== undefined && layer.source.kind !== 'user') add('confirmedDowngrade', 'Only the user layer can confirm a downgrade.');
  if (layer.env) {
    const entries = Object.entries(layer.env);
    if (entries.length > MAX_ENV_VARS) add('env', `At most ${MAX_ENV_VARS} variables per layer.`);
    for (const [name, value] of entries) {
      add(`env.${name}`, envNameProblem(name));
      if (value !== null) add(`env.${name}`, typeof value === 'string' ? envValueProblem(value) : 'Values must be text or null.');
    }
  }
  for (const key of ['addArgs', 'removeArgs'] as const) {
    const list = layer[key];
    if (!list) continue;
    if (list.length > MAX_ARGS) add(key, `At most ${MAX_ARGS} arguments per list.`);
    list.forEach((arg, i) => add(`${key}[${i}]`, argProblem(arg)));
  }
  if (layer.toggles) for (const id of Object.keys(layer.toggles)) if (!toggleIds.has(id)) add(`toggles.${id}`, 'Unknown toggle.');
  return errors;
}

type Source = LayerSource;

export function effectiveProfile(profile: LaunchProfile | null, capabilities: (runnerId: string | null) => readonly string[]): EffectiveProfile {
  const out: EffectiveProfile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
  if (!profile) return out;
  const layers = profile.layers.filter((layer, i, all) => layer.source.kind !== 'user' || all.findIndex(l => l.source.kind === 'user') === i);
  const label = (layer: ProfileLayer, i: number) => layer.source.kind === 'user' ? 'user' : `recipe ${layer.source.recipeId} (layer ${i})`;
  const ignore = (where: string, reason: string) => out.ignored.push({ where, reason });
  const ordered = [...layers.filter(l => l.source.kind === 'recipe'), ...layers.filter(l => l.source.kind === 'user')];

  // Pre-pass: the final valid runner decides toggle support.
  for (const [i, layer] of ordered.entries()) {
    if (layer.runner === undefined) continue;
    const problem = runnerProblem(layer.runner);
    if (problem) ignore(`${label(layer, i)}.runner`, problem);
    else out.runner = { value: layer.runner, source: layer.source };
  }
  const supported = (def: ToggleDef) => !def.requires || capabilities(out.runner?.value ?? null).includes(def.requires);

  const added = new Map<string, Source>();
  const removed = new Map<string, Source>();
  for (const [i, layer] of ordered.entries()) {
    const where = label(layer, i);
    if (layer.confirmedDowngrade !== undefined && layer.source.kind !== 'user') ignore(`${where}.confirmedDowngrade`, 'Only the user layer can confirm a downgrade.');

    for (const [id, on] of Object.entries(layer.toggles ?? {})) {
      const def = TOGGLES.find(t => t.id === id);
      if (!def || typeof on !== 'boolean') { ignore(`${where}.toggles.${id}`, 'Unknown toggle.'); continue; }
      const ok = supported(def);
      out.toggles[id] = { value: on, source: layer.source, supported: ok };
      if (on && ok) for (const [name, value] of Object.entries(def.env)) out.env[name] = { value, source: layer.source };
    }

    let count = 0;
    for (const [name, value] of Object.entries(layer.env ?? {})) {
      const problem = envNameProblem(name) ?? (value === null ? null : typeof value === 'string' ? envValueProblem(value) : 'Values must be text or null.');
      if (problem) { ignore(`${where}.env.${name}`, problem); continue; }
      if (++count > MAX_ENV_VARS) { ignore(`${where}.env.${name}`, `At most ${MAX_ENV_VARS} variables per layer.`); continue; }
      if (value === null) delete out.env[name];
      else out.env[name] = { value, source: layer.source };
    }

    const argList = (key: 'removeArgs' | 'addArgs') => {
      const accepted: string[] = [];
      (layer[key] ?? []).forEach((arg, n) => {
        const problem = argProblem(arg);
        if (problem) ignore(`${where}.${key}[${n}]`, problem);
        else if (accepted.length >= MAX_ARGS) ignore(`${where}.${key}[${n}]`, `At most ${MAX_ARGS} arguments per list.`);
        else accepted.push(arg);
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

export function profileHash(effective: EffectiveProfile): string {
  const env = Object.fromEntries(Object.keys(effective.env).sort().map(k => [k, effective.env[k].value]));
  const canonical = JSON.stringify({
    runner: effective.runner?.value ?? null,
    env,
    addArgs: effective.addArgs.map(a => a.value),
    removeArgs: effective.removeArgs.map(a => a.value).sort(),
  });
  return sha256Hex(canonical);
}

/** Synchronous SHA-256 so this module stays free of node builtins (the renderer imports it too). */
function sha256Hex(text: string): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((bytes.length * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (bytes.length * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map(x => x.toString(16).padStart(8, '0')).join('');
}
