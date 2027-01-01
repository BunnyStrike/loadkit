// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { isAutomaticRecipe } from '../shared/recipe-automation';
import type { GameEntry } from '../shared/types';
import { makeCatalog } from './fixtures/signed-catalog-v3';
import { createRecipeDrafts, RECIPE_SUBMISSION_ENDPOINT } from './recipe-drafts';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const INVITE = 'invite_0123456789abcdefghij';
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'loadkit-drafts-')), directory = join(root, 'recipe-drafts');
  roots.push(root); mkdirSync(directory);
  let on = true;
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 })), warn = vi.fn();
  const drafts = createRecipeDrafts({ directory, enabled: () => on, catalogOrigin: 'https://dl.example.test', fetch: fetcher, warn });
  const put = (name: string, value: unknown) => writeFileSync(join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));
  return { directory, drafts, fetcher, warn, put, off: () => { on = false; } };
}
const catalogGame: GameEntry = { id: 'real', name: 'Real name', art: {}, steamAppId: '123', recipes: [{ id: 'synthetic-guide', title: 'Signed', category: 'fix', riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [] }] };

it('adds a draft to its game as unverified, apart from a signed recipe with the same slug', () => {
  const f = setup(); f.put('mine.json', makeCatalog());
  const games = [catalogGame], merged = f.drafts.merge(games);
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({ id: 'real', name: 'Real name' });
  expect(merged[0].recipes.map((r) => [r.id, r.trust])).toEqual([['synthetic-guide', undefined], ['draft:synthetic-guide', 'unverified']]);
  expect(isAutomaticRecipe(merged[0].recipes[1], { finishingApplied: true })).toBe(false);
  expect(games[0].recipes).toHaveLength(1);
  expect(f.drafts.merge([])[0].recipes).toHaveLength(1);
});

it('shows nothing when developer mode is off', async () => {
  const f = setup(); f.put('mine.json', makeCatalog()); f.put('invite.txt', INVITE); f.off();
  expect(f.drafts.merge([catalogGame])).toEqual([catalogGame]);
  expect(await f.drafts.send('draft:synthetic-guide')).toEqual({ ok: false, error: 'missing' });
  expect(f.fetcher).not.toHaveBeenCalled();
});

it('skips files it cannot use, says why once, and keeps the good one', () => {
  const f = setup(), two = structuredClone(makeCatalog()) as any;
  two.games = [];
  f.put('a-broken.json', '{'); f.put('b-empty.json', two); f.put('c-good.json', makeCatalog()); f.put('d-same.json', makeCatalog());
  f.put('e-big.json', ' '.repeat(200_000)); f.put('notes.txt', 'x');
  symlinkSync(join(f.directory, 'c-good.json'), join(f.directory, 'f-link.json'));
  mkdirSync(join(f.directory, 'g-folder.json'));
  expect(f.drafts.merge([])).toHaveLength(1);
  f.drafts.merge([]);
  expect(f.warn).toHaveBeenCalledTimes(6);
});

it('sends exactly the file with the invite code, and only when asked', async () => {
  const f = setup(), text = JSON.stringify(makeCatalog(), null, 2);
  f.put('mine.json', text);
  expect(await f.drafts.send('draft:synthetic-guide')).toEqual({ ok: false, error: 'no-invite' });
  f.put('invite.txt', `${INVITE}\n`);
  expect(await f.drafts.send('synthetic-guide')).toEqual({ ok: false, error: 'missing' });
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await f.drafts.send('draft:synthetic-guide')).toEqual({ ok: true });
  const [url, init] = f.fetcher.mock.calls[0];
  expect(url).toBe(RECIPE_SUBMISSION_ENDPOINT);
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: text, headers: { authorization: `Bearer ${INVITE}` } });
  for (const [status, error] of [[401, 'invite-refused'], [404, 'closed'], [409, 'already-sent'], [422, 'refused'], [429, 'rate-limited'], [503, 'refused']] as const) {
    f.fetcher.mockResolvedValueOnce(new Response(null, { status }));
    expect(await f.drafts.send('draft:synthetic-guide')).toEqual({ ok: false, error });
  }
  f.fetcher.mockRejectedValueOnce(new Error('offline'));
  expect(await f.drafts.send('draft:synthetic-guide')).toEqual({ ok: false, error: 'network' });
});

it('adds a draft for several stores to each of those games', () => {
  const f = setup(), draft = structuredClone(makeCatalog()) as any;
  f.put('mine.json', draft);
  const id = f.drafts.merge([])[0];
  const merged = f.drafts.merge([catalogGame, { ...catalogGame, id: 'other' }, { ...catalogGame, id: 'apart', steamAppId: '999' }]);
  expect(id.steamAppId).toBe('123');
  expect(merged.map((g) => g.recipes.length)).toEqual([2, 2, 1]);
});
