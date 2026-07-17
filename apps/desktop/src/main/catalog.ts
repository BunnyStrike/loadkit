import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { AppEntry } from '../shared/types';

// Baked into every shipped binary — installed clients keep calling it forever, so this
// stays on the brand-owned domain, not the fleet's internal one.
const DEFAULT_URL = process.env.LOADKIT_CATALOG_URL ?? 'https://api.getloadkit.com/api/v1/catalog';
const TTL_MS = 30 * 60 * 1000; // 30 min
const TIMEOUT_MS = 4000;

// seed.json is bundled next to the renderer output; in dev it lives in src.
function seedPath(): string {
  return app?.isPackaged
    ? join(process.resourcesPath, 'seed.json')
    : join(__dirname, '../../src/renderer/catalog/seed.json');
}

async function readSeedCatalog(): Promise<AppEntry[]> {
  try {
    const raw = JSON.parse(await readFile(seedPath(), 'utf-8'));
    return Array.isArray(raw) ? (raw as AppEntry[]) : [];
  } catch (err) {
    console.error('[loadkit] failed to read seed catalog', err);
    return [];
  }
}

/** Fetch the live catalog. Throws on non-200, timeout, or a malformed body — the caller
 *  (loadCatalog) turns any throw into the seed fallback. */
export async function fetchLiveCatalog(
  url: string,
  deps: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AppEntry[]> {
  const doFetch = deps.fetchImpl ?? fetch;
  const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadkit catalog ${res.status}`);
  const body: unknown = await res.json();
  const apps = (body as { apps?: unknown })?.apps;
  if (!Array.isArray(apps)) throw new Error('loadkit catalog: no apps array');
  return apps as AppEntry[];
}

let cache: { at: number; entries: AppEntry[] } | null = null;

/** Test-only: clear the module-level TTL cache. */
export function __resetCatalogCache(): void {
  cache = null;
}

/** Live-then-seed catalog load, TTL-cached. A successful live fetch is cached; a seed
 *  fallback is NOT cached (so the next call retries live). Never throws. */
export async function loadCatalog(
  deps: {
    fetchImpl?: typeof fetch;
    readSeed?: () => Promise<AppEntry[]>;
    url?: string;
    now?: () => number;
  } = {},
): Promise<AppEntry[]> {
  const now = deps.now ?? Date.now;
  if (cache && now() - cache.at < TTL_MS) return cache.entries;

  const url = deps.url ?? DEFAULT_URL;
  try {
    const entries = await fetchLiveCatalog(url, { fetchImpl: deps.fetchImpl });
    cache = { at: now(), entries };
    return entries;
  } catch (err) {
    console.warn('[loadkit] live catalog fetch failed, using bundled seed:', err);
    return (deps.readSeed ?? readSeedCatalog)();
  }
}
