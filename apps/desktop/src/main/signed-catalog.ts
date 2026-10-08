import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CatalogCache } from '@rig/catalog/cache';
import { canonical } from '@rig/catalog/catalog-format';
import type { GameCatalogStatus, GameEntry, ReadOnlyRecipe } from '../shared/types';

type Accepted = NonNullable<Awaited<ReturnType<CatalogCache['current']>>>;
export interface CatalogConfig { origin: string; keys: Record<string, JsonWebKey> }
/** Operator-only opt-in. No default endpoint/key and no renderer-controlled trust settings. */
export function readCatalogConfig(path: string): CatalogConfig {
  if (!isAbsolute(path) || statSync(path).size > 65536) throw new Error('Catalog configuration must be a small absolute-path JSON file.');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || Object.keys(value).sort().join(',') !== 'keys,origin' || typeof value.origin !== 'string') throw new Error('Invalid catalog configuration.');
  const origin = new URL(value.origin);
  if (origin.protocol !== 'https:' || origin.origin !== value.origin) throw new Error('Catalog configuration requires an HTTPS origin.');
  if (!value.keys || Array.isArray(value.keys) || typeof value.keys !== 'object' || !Object.keys(value.keys).length || Object.keys(value.keys).length > 20) throw new Error('Catalog configuration requires trusted public keys.');
  for (const [id, key] of Object.entries(value.keys) as [string, Record<string, unknown>][]) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || !key || Object.keys(key).some(k => !['kty', 'crv', 'x', 'ext', 'key_ops', 'alg'].includes(k))
      || key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key.x)
      || (key.key_ops !== undefined && JSON.stringify(key.key_ops) !== '["verify"]')
      || (key.alg !== undefined && key.alg !== 'EdDSA' && key.alg !== 'Ed25519') || (key.ext !== undefined && typeof key.ext !== 'boolean')) throw new Error('Catalog configuration contains an invalid public key.');
    createPublicKey({ key, format: 'jwk' });
  }
  return value as CatalogConfig;
}
export function catalogDirectory(userData: string, config: CatalogConfig): string {
  return join(userData, 'loadkit', 'public-catalog', createHash('sha256').update(canonical(config)).digest('hex'));
}
function adapt(accepted: Accepted, status: GameCatalogStatus): GameEntry[] {
  return accepted.catalog.games.map(game => ({
    // Existing guides/benchmarks join by slug. Preserve the signed UUID separately.
    id: game.slug, name: game.name, summary: game.summary, steamAppId: game.steamAppId,
    epicId: game.epicId, gogId: game.gogId, battleNetId: game.battleNetId, art: {}, recipes: [],
    readOnlyCatalog: { ...status, gameId: game.id, recipes: game.recipes.map(recipe => ({
      id: recipe.id, title: recipe.title, category: recipe.category, riskClass: recipe.riskClass,
      problem: recipe.problem, introText: recipe.intro, prerequisitesText: recipe.prerequisites,
      caveatsText: recipe.caveats, appliesTo: recipe.appliesTo, provenance: recipe.provenance,
      verifiedOn: recipe.verifiedOn,
      steps: recipe.steps.map(step => step.kind === 'prefix-dependency'
        ? { ...step, depComponents: step.depComponents.map(c => c.value) } : step),
      // Qualification and automaticApply never become executable recipe authority.
    } satisfies ReadOnlyRecipe)) },
  }));
}
export interface SignedCatalogDeps {
  cache: Pick<CatalogCache, 'current' | 'refresh'> | null;
  readSeed: () => Promise<GameEntry[]>;
  onChanged?: () => void;
  now?: () => number;
  random?: () => number;
  configurationError?: string;
}
/** Reads are local. A single background task owns conditional network refresh/retry. */
export function createSignedCatalog(deps: SignedCatalogDeps) {
  const now = deps.now ?? Date.now;
  let accepted: Accepted | null = null;
  let seed: GameEntry[] = [];
  let initialized: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let abort: AbortController | undefined;
  let disposed = false;
  let failures = 0;
  let checkedAt: number | null = null;
  let nextRefreshAt: number | null = null;
  let error: string | null = deps.configurationError ?? null;
  const changed = () => { if (!disposed) deps.onChanged?.(); };
  function status(): GameCatalogStatus {
    const payload = accepted?.signed.payload;
    return { mode: 'read-only', source: accepted ? 'signed-cache' : 'bundled-seed',
      version: payload?.version ?? null, issuedAt: payload?.issuedAt ?? null, expiresAt: payload?.expiresAt ?? null,
      policyFresh: !!payload && payload.expiresAt > now() && payload.issuedAt <= now() + 300000,
      refreshing: !!pending, lastCheckedAt: checkedAt, nextRefreshAt, error };
  }
  async function initialize() {
    if (!initialized) initialized = (async () => {
      try { seed = await deps.readSeed(); }
      catch { error ??= 'The bundled game catalog could not be read.'; }
      if (deps.cache) {
        try { accepted = await deps.cache.current(); }
        catch { error = 'The saved catalog could not be verified. It has been retained for recovery; refresh cannot reset it.'; }
      }
    })();
    await initialized;
  }
  function schedule(delay: number) {
    if (disposed || !deps.cache) return;
    if (timer) clearTimeout(timer);
    nextRefreshAt = now() + delay;
    timer = setTimeout(() => { timer = undefined; nextRefreshAt = null; void refresh(); }, delay);
    timer.unref?.();
  }
  function refresh(): Promise<void> {
    if (pending) return pending;
    if (disposed || !deps.cache) return Promise.resolve();
    if (timer) clearTimeout(timer);
    timer = undefined; nextRefreshAt = null;
    abort = new AbortController();
    const signal = abort.signal;
    pending = (async () => {
      await initialize();
      if (disposed) return;
      try {
        const next = await deps.cache!.refresh(signal);
        if (disposed) return;
        accepted = next; checkedAt = now(); failures = 0; error = null;
      } catch {
        if (disposed) return;
        failures++;
        error = 'Catalog refresh unavailable. Showing saved browsing information; no changes can be applied.';
      }
    })().finally(() => {
      pending = undefined; abort = undefined;
      if (!disposed) {
        const base = failures ? Math.min(30_000 * 2 ** Math.min(failures - 1, 5), 15 * 60_000) : 30 * 60_000;
        schedule(base + Math.floor(base * 0.2 * (deps.random ?? Math.random)()));
        changed();
      }
    });
    changed();
    return pending;
  }
  return {
    async start() { await initialize(); if (!disposed && !pending && !timer) schedule(Math.floor(3000 * (deps.random ?? Math.random)())); },
    async read() {
      await initialize();
      const state = status();
      return accepted ? adapt(accepted, state) : seed.map(game => ({
        id: game.id, name: game.name, summary: game.summary, steamAppId: game.steamAppId, epicId: game.epicId,
        gogId: game.gogId, battleNetId: game.battleNetId, art: game.art, recipes: [],
        readOnlyCatalog: { ...state, gameId: null, recipes: [] },
      }));
    },
    status,
    refresh,
    dispose() { disposed = true; if (timer) clearTimeout(timer); timer = undefined; nextRefreshAt = null; abort?.abort(); },
  };
}
export function configuredCatalog(userData: string, configPath: string, readSeed: SignedCatalogDeps['readSeed'], onChanged: () => void) {
  try {
    const config = readCatalogConfig(configPath);
    return createSignedCatalog({ cache: new CatalogCache({ ...config, directory: catalogDirectory(userData, config) }), readSeed, onChanged });
  } catch {
    // Do not expose paths or key material, and never silently fall back to legacy HTTP.
    return createSignedCatalog({ cache: null, readSeed, onChanged, configurationError: 'Signed catalog configuration is invalid. Check the local catalog configuration file.' });
  }
}
