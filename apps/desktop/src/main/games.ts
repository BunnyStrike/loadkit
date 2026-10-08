import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { GameEntry } from '../shared/types';

// Baked into every shipped binary alongside the catalog host — same reasoning: installed
// clients call it forever, so it stays on the brand-owned domain.
const DEFAULT_URL = process.env.LOADKIT_GAMES_URL ?? 'https://api.getloadkit.com/api/v1/games';
const TTL_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 4000;

function seedPath(): string {
  return app?.isPackaged
    ? join(process.resourcesPath, 'games-seed.json')
    : join(__dirname, '../../src/renderer/catalog/games-seed.json');
}

/** Strict signed-mode seed reader: unavailable is not an authoritative empty catalog. */
export async function readBundledGameMetadata(): Promise<GameEntry[]> {
  return parseBundledGameMetadata(JSON.parse(await readFile(seedPath(), 'utf-8')));
}
export function parseBundledGameMetadata(raw: unknown): GameEntry[] {
  if (!Array.isArray(raw) || raw.some(game => !game || typeof game !== 'object'
    || typeof game.id !== 'string' || !game.id || typeof game.name !== 'string' || !game.name
    || !game.art || typeof game.art !== 'object' || Array.isArray(game.art)
    || ['steamAppId', 'epicId', 'gogId', 'battleNetId', 'summary'].some(key => game[key] !== undefined && typeof game[key] !== 'string'))) {
    throw new Error('Bundled game metadata is malformed.');
  }
  return raw as GameEntry[];
}

export async function readSeedGames(): Promise<GameEntry[]> {
  try {
    const raw = JSON.parse(await readFile(seedPath(), 'utf-8'));
    return Array.isArray(raw) ? (raw as GameEntry[]) : [];
  } catch (err) {
    console.error('[loadkit] failed to read seed games', err);
    return [];
  }
}

/** Fetch the live games feed. Throws on non-200, timeout, or a malformed body — the caller
 *  (loadGames) turns any throw into the seed fallback. */
export async function fetchLiveGames(
  url: string,
  deps: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<GameEntry[]> {
  const doFetch = deps.fetchImpl ?? fetch;
  const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadkit games ${res.status}`);
  const body: unknown = await res.json();
  const games = (body as { games?: unknown })?.games;
  if (!Array.isArray(games)) throw new Error('loadkit games: no games array');
  return games as GameEntry[];
}

let cache: { at: number; entries: GameEntry[] } | null = null;

/** Test-only: clear the module-level TTL cache. */
export function __resetGamesCache(): void {
  cache = null;
}

/** Live-then-seed load, TTL-cached. A live fetch is cached; a seed fallback is NOT
 *  (so the next call retries live). Never throws. Mirrors catalog.ts exactly. */
export async function loadGames(
  deps: {
    fetchImpl?: typeof fetch;
    readSeed?: () => Promise<GameEntry[]>;
    url?: string;
    now?: () => number;
  } = {},
): Promise<GameEntry[]> {
  const now = deps.now ?? Date.now;
  if (cache && now() - cache.at < TTL_MS) return cache.entries;

  try {
    const entries = await fetchLiveGames(deps.url ?? DEFAULT_URL, { fetchImpl: deps.fetchImpl });
    cache = { at: now(), entries };
    return entries;
  } catch (err) {
    console.warn('[loadkit] live games fetch failed, using bundled seed:', err);
    return (deps.readSeed ?? readSeedGames)();
  }
}
