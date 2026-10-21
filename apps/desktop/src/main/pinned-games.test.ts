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
    cachedPinnedGames: vi.fn().mockReturnValue(['steam:5']),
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
    expect(await t.svc.list()).toEqual(['steam:1']);
  });

  it('set notifies the optimistic list without fetching the library', async () => {
    const t = setup('tok');
    await t.svc.set('steam:5', true);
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
