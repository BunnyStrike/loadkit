import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCatalogV2 } from '@rig/catalog/catalog-format-v2';
import { DRAFT_PREFIX, type RecipeDraftSendResult } from '../shared/recipe-trust';
import type { GameEntry } from '../shared/types';
import { adaptCatalog } from './catalog-adapter';

/**
 * Unverified recipes: a tester's own files in `<userData>/loadkit/recipe-drafts/`, one recipe per `.json` file in the
 * catalog format. They exist only while developer mode is on. They never come from the network, never apply by
 * themselves, and go through the same checks and apply engine as a signed recipe, pinned downloads included.
 * `invite.txt` beside them holds the tester's invite code for sending one in.
 */
export const RECIPE_SUBMISSION_ENDPOINT = 'https://api.getloadkit.com/api/v1/recipe-submissions';
const MAX_FILES = 50, MAX_BYTES = 128 * 1024;
const STORE_IDS = ['steamAppId', 'epicId', 'gogId', 'battleNetId'] as const;

export interface RecipeDraft { game: GameEntry; text: string }
export interface RecipeDraftDeps {
  directory: string;
  enabled: () => boolean;
  catalogOrigin: string;
  fetch: typeof fetch;
  warn?: (message: string) => void;
}

/** A regular file of bounded size; never follows a link. */
function readSmall(path: string, limit: number): string {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('not a file of a usable size');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function createRecipeDrafts(deps: RecipeDraftDeps) {
  const warn = deps.warn ?? ((message: string) => console.warn(`[loadkit] ${message}`));
  const warned = new Set<string>();

  function read(): RecipeDraft[] {
    if (!deps.enabled()) return [];
    let names: string[];
    try { names = readdirSync(deps.directory).filter((n) => n.endsWith('.json')).sort().slice(0, MAX_FILES); } catch { return []; }
    const drafts: RecipeDraft[] = [], seen = new Set<string>();
    for (const name of names) {
      try {
        const text = readSmall(join(deps.directory, name), MAX_BYTES);
        const catalog = parseCatalogV2(text);
        if (catalog.games.length !== 1 || catalog.games[0].recipes.length !== 1) throw new Error('a draft file holds exactly one game with one recipe');
        const [game] = adaptCatalog(catalog, deps.catalogOrigin);
        const recipe = game.recipes[0];
        if (!recipe) throw new Error('its steps do not match its downloads');
        // Its own id, so its undo record and settings never mix with those of a signed recipe with the same name.
        const id = DRAFT_PREFIX + recipe.id;
        if (seen.has(id)) throw new Error('another draft has the same slug');
        seen.add(id);
        drafts.push({ text, game: { ...game, recipes: [{ ...recipe, id, trust: 'unverified' }] } });
      } catch (error) {
        const line = `Recipe draft ${name} was skipped: ${(error instanceof Error ? error.message : 'unreadable').slice(0, 500)}`;
        if (!warned.has(line)) { warned.add(line); warn(line); }
      }
    }
    return drafts;
  }

  return {
    /** The catalog's games with the drafts added to the games they are for. The input is not changed. */
    merge(games: readonly GameEntry[]): GameEntry[] {
      const out = [...games];
      for (const { game } of read()) {
        // A draft can name several stores, and the catalog can hold those as separate games.
        const same = (g: GameEntry) => STORE_IDS.some((key) => game[key] !== undefined && g[key] === game[key]);
        if (!out.some(same)) out.push(game);
        else out.forEach((g, at) => { if (same(g)) out[at] = { ...g, recipes: [...g.recipes, ...game.recipes] }; });
      }
      return out;
    },
    /** Sends one draft for review, exactly as it is on disk. Needs an invite code; never throws. */
    async send(recipeId: unknown): Promise<RecipeDraftSendResult> {
      const draft = read().find((d) => d.game.recipes[0].id === recipeId);
      if (!draft) return { ok: false, error: 'missing' };
      let invite = '';
      try { invite = readSmall(join(deps.directory, 'invite.txt'), 1024).trim(); } catch { /* none yet */ }
      if (!/^[A-Za-z0-9_-]{20,200}$/.test(invite)) return { ok: false, error: 'no-invite' };
      try {
        const response = await deps.fetch(RECIPE_SUBMISSION_ENDPOINT, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${invite}` }, body: draft.text,
        });
        if (response.ok) return { ok: true };
        const error = response.status === 401 ? 'invite-refused' : response.status === 404 ? 'closed'
          : response.status === 409 ? 'already-sent' : response.status === 429 ? 'rate-limited' : 'refused';
        warn(`Recipe draft was not accepted: HTTP ${response.status}`);
        return { ok: false, error };
      } catch { return { ok: false, error: 'network' }; }
    },
  };
}
