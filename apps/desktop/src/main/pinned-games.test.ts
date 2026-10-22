import { describe, expect, it, vi } from 'vitest';
import { createPinnedGamesService, readLocalPins } from './pinned-games';

function setup(token: string | null = null, initial?: string) {
  let file = initial;
  const files = {
    readFile: () => { if (file === undefined) throw new Error('ENOENT'); return file; },
    writeFile: (_p: string, d: string) => { file = d; },
  };
  const library = {
    getLibrary: vi.fn().mockResolvedValue({ favorites: [], recent: [], pinnedGames: [{ gameKey: 'steam:1', pinnedAt: 't' }] }),
    togglePinnedGame: vi.fn().mockResolvedValue(undefined),
    cachedPinnedGames: vi.fn().mockResolvedValue(['steam:5']),
  };
  const notify = vi.fn();
  const svc = createPinnedGamesService({ getToken: () => token, path: 'p', library, notify, files });
  return { svc, library, notify, peek: () => file };
}

describe('pinned games, signed out', () => {
  it('add/remove persist to the local file, newest first, and notify', async () => {
    const t = setup();
    await t.svc.set('steam:1', true);
    await t.svc.set('gog:2', true);
    expect(JSON.parse(t.peek()!)).toEqual(['gog:2', 'steam:1']);
    expect(t.notify).toHaveBeenLastCalledWith(['gog:2', 'steam:1']);
    await t.svc.set('steam:1', false);
    expect(await t.svc.list()).toEqual(['gog:2']);
    expect(t.library.togglePinnedGame).not.toHaveBeenCalled();
  });

  it('a corrupt file reads as empty', () => {
    expect(readLocalPins('p', { readFile: () => '{nope', writeFile: () => {} })).toEqual([]);
    expect(readLocalPins('p', { readFile: () => '{"a":1}', writeFile: () => {} })).toEqual([]);
  });
});

describe('pinned games, signed in', () => {
  it('set goes to the account, list reads the account', async () => {
    const t = setup('tok');
    await t.svc.set('steam:5', true);
    expect(t.library.togglePinnedGame).toHaveBeenCalledWith('steam:5', true);
    expect(await t.svc.list()).toEqual(['steam:5']); // cache first
  });

  it('list answers from the cache, refreshes in the background and pushes only a change', async () => {
    const t = setup('tok');
    expect(await t.svc.list()).toEqual(['steam:5']);
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalledWith(['steam:1']));
  });

  it('background refresh does not push [] when the library has no pinnedGames (owner unknown)', async () => {
    const t = setup('tok');
    t.library.getLibrary.mockResolvedValue({ favorites: [], recent: [] });
    expect(await t.svc.list()).toEqual(['steam:5']);
    await new Promise(r => setTimeout(r, 10));
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('list with an empty cache waits for the library', async () => {
    const t = setup('tok');
    t.library.cachedPinnedGames.mockResolvedValue([]);
    expect(await t.svc.list()).toEqual(['steam:1']);
  });

  it('mergeOnSignIn keeps local pins that were neither accepted nor queued', async () => {
    const t = setup('tok', JSON.stringify(['steam:7', 'steam:8']));
    t.library.togglePinnedGame.mockImplementation(async (k: string) => k !== 'steam:8');
    await t.svc.mergeOnSignIn([]);
    expect(readLocalPins('p', { readFile: () => t.peek()!, writeFile: () => undefined })).toEqual(['steam:8']);
  });

  it('publish pushes the cached list without fetching the library', async () => {
    const t = setup('tok');
    await t.svc.publish();
    expect(t.notify).toHaveBeenCalledWith(['steam:5']);
    expect(t.library.getLibrary).not.toHaveBeenCalled();
  });

  it('mergeOnSignIn posts only the missing keys and clears local', async () => {
    const t = setup('tok', JSON.stringify(['steam:1', 'gog:2', 'epic:3']));
    await t.svc.mergeOnSignIn(['steam:1']);
    expect(t.library.togglePinnedGame.mock.calls).toEqual([['epic:3', true], ['gog:2', true]]);
    expect(JSON.parse(t.peek()!)).toEqual([]);
  });

  it('sessionChanged merges local pins into the account then pushes the list', async () => {
    const t = setup('tok', JSON.stringify(['gog:2']));
    await t.svc.sessionChanged();
    expect(t.library.togglePinnedGame).toHaveBeenCalledWith('gog:2', true);
    expect(t.notify).toHaveBeenCalled();
  });

  it('sign-out shows the local list again', async () => {
    const t = setup(null, JSON.stringify(['gog:2']));
    await t.svc.sessionChanged();
    expect(t.notify).toHaveBeenCalledWith(['gog:2']);
  });
});
