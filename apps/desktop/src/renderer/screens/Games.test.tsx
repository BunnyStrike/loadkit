import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { InstalledGame } from '@shared/types';
import { getDefaultStore } from 'jotai';
import { Games } from './Games';
import { DEFAULT_GAMES_FILTER, gamesFilterAtom } from '../lib/gamesFilter';
import { nodelessFocusableKeys } from '../input/navTrace';
import { seenFixes } from '../lib/seenFixes';

// Real focus system, same as every other screen test in this suite (FocusableTile.test.tsx,
// Library.nav.test.tsx, ...) — Games builds its own focusable tiles rather than reusing
// Grid/FocusableTile (those are typed directly to AppEntry, not LibraryGame), but it uses the
// same Norigin useFocusable() hook, which throws if init() hasn't run.
//
// setFocus is additionally mocked (like Library.test.tsx / Account.test.tsx) so the "which
// focus key does mount/resolution target" tests below don't depend on jsdom's layout engine.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

init({ debug: false, visualDebug: false });

const libraryGame = (name: string, recipeCount: number, store: InstalledGame['store'] = 'steam', appId = name) => ({
  installed: { appId, name, installDir: `/games/${name}`, store, libraryPath: '/games' },
  game: recipeCount ? { id: 'ds', name, art: {}, recipes: [] } : null,
  applicableRecipes: Array.from({ length: recipeCount }, (_, i) => ({
    id: `r${i}`, title: `Recipe ${i}`, category: 'fix', riskClass: 'standard', problem: 'p', steps: [],
    appliesTo: ['steamdeck-lcd'], provenance: [], verifiedOn: [],
  })),
});

beforeEach(() => {
  window.localStorage.clear();
  getDefaultStore().set(gamesFilterAtom, DEFAULT_GAMES_FILTER);
  (window as any).loadkit = {
    getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1), libraryGame('Unknown', 0)]),
    launchGame: vi.fn(async () => ({ ok: true })),
  };
  vi.mocked(setFocus).mockClear();
});

describe('Games playtime and New fix badge', () => {
  const mount = () => render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);

  it('shows synced Steam playtime and nothing for Epic or zero', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [
      { ...libraryGame('Dead Space', 0, 'steam'), owned: { appId: 'Dead Space', name: 'Dead Space', playtimeMinutes: 2460 } },
      { ...libraryGame('Alan Wake 2', 0, 'epic'), owned: { appId: 'Alan Wake 2', name: 'Alan Wake 2', store: 'epic' } },
      { ...libraryGame('Portal', 0, 'steam'), owned: { appId: 'Portal', name: 'Portal', playtimeMinutes: 0 } },
    ]);
    mount();
    await waitFor(() => expect(screen.getByText('Alan Wake 2')).toBeInTheDocument());
    expect(screen.getByText('Steam · 41 h')).toBeInTheDocument();
    const tileText = (name: string) => screen.getByText(name).closest('button')!.textContent ?? '';
    expect(tileText('Alan Wake 2')).not.toMatch(/ h|min/);
    expect(tileText('Portal')).not.toMatch(/ h|min/);
    expect(screen.queryByText(/0 h/)).toBeNull();
  });

  it('ids that first arrive on a later push are baseline, not new (fresh install, catalog loading)', async () => {
    let push: (m: unknown) => void = () => undefined;
    const st = (ids: string[]) => ({ 'steam:Dead Space': { needsRepair: false, updateReady: false, unappliedFixes: ids.length, unappliedFixIds: ids } });
    (window as any).loadkit.onGameStatusesChanged = (cb: (m: unknown) => void) => { push = cb; cb(st([])); return () => undefined; };
    mount();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    act(() => push(st(['r0'])));
    await waitFor(() => expect(screen.getByText('1 fix')).toBeInTheDocument());
    expect(screen.queryByText('New fix')).toBeNull();
    act(() => push(st(['r0', 'r1'])));
    expect(screen.getByText('New fix')).toBeInTheDocument();
  });

  it('badges a fix that arrived after the first run, and clears once seen', async () => {
    let push: (m: unknown) => void = () => undefined;
    const st = (ids: string[]) => ({ 'steam:Dead Space': { needsRepair: false, updateReady: false, unappliedFixes: ids.length, unappliedFixIds: ids } });
    (window as any).loadkit.onGameStatusesChanged = (cb: (m: unknown) => void) => { push = cb; cb(st(['r0'])); return () => undefined; };
    mount();
    await waitFor(() => expect(screen.getByText('1 fix')).toBeInTheDocument());
    expect(screen.queryByText('New fix')).toBeNull(); // first run seeds what exists
    act(() => push(st(['r0', 'r1'])));
    expect(screen.getByText('New fix')).toBeInTheDocument();
    seenFixes.markSeen('steam:Dead Space', ['r1']);
    act(() => push(st(['r0', 'r1', 'r2'])));
    expect(screen.getByText('New fix')).toBeInTheDocument(); // r2 is new
    seenFixes.markSeen('steam:Dead Space', ['r2']);
    act(() => push({ 'steam:Dead Space': { ...st(['r0', 'r1', 'r2'])['steam:Dead Space'], updateReady: true } }));
    expect(screen.queryByText('New fix')).toBeNull();
  });
});

describe('Games', () => {
  it('each game card has one real focus target, including manual games', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [
      libraryGame('Dead Space', 1, 'steam'), libraryGame('Alan Wake 2', 0, 'epic'), libraryGame('Mine', 0, 'manual'),
    ]);
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Alan Wake 2')).toBeInTheDocument());
    expect(nodelessFocusableKeys()).toEqual([]);
    for (const name of ['Dead Space', 'Alan Wake 2', 'Mine']) {
      const tile = screen.getByText(name).closest('button')!;
      expect(tile.parentElement!.querySelectorAll('[data-focusable="true"]')).toHaveLength(1);
    }
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('lists every installed game, including ones with no catalog row', async () => {
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeTruthy());
    expect(screen.getByText('Unknown')).toBeTruthy();
  });

  it('shows a fix-count chip from the status map and updates it live', async () => {
    let push: (m: unknown) => void = () => undefined;
    (window as any).loadkit.onGameStatusesChanged = (cb: (m: unknown) => void) => {
      push = cb;
      cb({ 'steam:Dead Space': { needsRepair: false, updateReady: false, unappliedFixes: 1 } });
      return () => undefined;
    };
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('1 fix')).toBeTruthy());
    act(() => push({ 'steam:Dead Space': { needsRepair: true, updateReady: false, unappliedFixes: 1 } }));
    expect(screen.getByText('Needs repair')).toBeTruthy();
    expect(screen.queryByText('1 fix')).toBeNull();
  });

  it('shows an Installed chip for an installed game with no status', async () => {
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeTruthy());
    // The filter bar also has an "Installed" button; the two tile chips are the non-buttons.
    expect(screen.getAllByText('Installed').filter((el) => el.closest('button[aria-pressed]') === null).length).toBe(2);
  });

  it('shows an empty state when no games are installed, mentioning both Steam and Epic', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/no games found/i)).toBeTruthy());
    expect(screen.getByText(/Connect Steam, Epic or GOG in Account/)).toBeTruthy();
  });

  describe('primary action opens the game page', () => {
    it.each([0, 1, 2])('opens details with %i applicable recipes without launching or skipping to a recipe', async (recipeCount) => {
      const entry = libraryGame('Dead Space', recipeCount);
      window.loadkit.getGameLibrary = vi.fn(async () => [entry]);
      const onOpenRecipe = vi.fn();
      const onOpenGameDetails = vi.fn();
      const onLaunch = vi.fn(async () => ({ ok: true }));
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch} onBack={vi.fn()} />);
      fireEvent.click((await screen.findByText('Dead Space')).closest('button')!);
      expect(onOpenGameDetails).toHaveBeenCalledWith(entry);
      expect(onOpenRecipe).not.toHaveBeenCalled();
      expect(onLaunch).not.toHaveBeenCalled();
    });
  });

  describe('quick launch failures', () => {
    it('degrades quietly (no throw) when launchGame resolves ok:false', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => ({ ok: false, reason: 'open-failed' }));
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile);
      expect(() => fireEvent.click(screen.getByRole('menuitem', { name: 'Launch' }))).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });

    it('degrades quietly (no throw) when launchGame itself rejects', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => { throw new Error('boom'); });
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile);
      expect(() => fireEvent.click(screen.getByRole('menuitem', { name: 'Launch' }))).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });
  });

  describe('per-tile source badge', () => {
    it('renders a Steam badge for a Steam-sourced entry', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      expect(screen.getByTestId('game-badge-steam:Dead Space').textContent).toBe('Steam');
    });

    it('renders an Epic badge for an Epic-sourced entry', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Control', 1, 'epic')]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Control'));
      expect(screen.getByTestId('game-badge-epic:Control').textContent).toBe('Epic');
    });
  });

  describe('composite key across stores', () => {
    it('renders BOTH entries when the same appId exists under different stores, with no key warning', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [
        libraryGame('Steam Copy', 1, 'steam', 'shared-id'),
        libraryGame('Epic Copy', 1, 'epic', 'shared-id'),
      ]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => expect(screen.getByText('Steam Copy')).toBeTruthy());
      expect(screen.getByText('Epic Copy')).toBeTruthy();
      expect(screen.getByTestId('game-badge-steam:shared-id').textContent).toBe('Steam');
      expect(screen.getByTestId('game-badge-epic:shared-id').textContent).toBe('Epic');
      // React's DUPLICATE-key warning (fired when two siblings share a `key`) is "Encountered
      // two children with the same key, ..." — distinct from its MISSING-key warning ('unique
      // "key" prop'), which this collision would never trigger since every element here DOES
      // have a key, just not necessarily a unique one. Asserting the console.error spy was never
      // called at all is the strongest form of this guard (any warning here is unexpected).
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('launches the correct entry when two tiles share an appId across stores', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [
        libraryGame('Steam Copy', 1, 'steam', 'shared-id'),
        libraryGame('Epic Copy', 1, 'epic', 'shared-id'),
      ]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const epicTile = (await waitFor(() => screen.getByText('Epic Copy'))).closest('button')!;
      fireEvent.contextMenu(epicTile);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Launch' }));
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'shared-id', store: 'epic' }),
      );
    });
  });

  describe('initial focus (the exact hardware regression: nothing focused, arrow keys no-op)', () => {
    it('focuses the grid once the scan resolves with games installed', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => expect(setFocus).toHaveBeenCalledWith('games-grid'));
      expect(setFocus).not.toHaveBeenCalledWith('games-back');
    });

    it('focuses the Back button directly, not the root, once the scan resolves with no games', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      // Previously this re-targeted the root ('games-root') on the bet that trackChildren would
      // delegate to the Back button. CDP measurement of that same pattern on Library, with an
      // empty catalog, showed focus landing on and staying on the empty root container instead —
      // so this must target the Back button directly.
      await waitFor(() => expect(setFocus).toHaveBeenCalledWith('games-back'));
      expect(setFocus).not.toHaveBeenCalledWith('games-grid');
      // 'games-back' must be the LAST call, winning over the unconditional root focus that also
      // fires (during the transient scanning window, before Back is even mounted).
      expect(vi.mocked(setFocus).mock.calls.at(-1)).toEqual(['games-back']);
    });
  });

  // Task 4: the manual add-a-game UI. `Add a game` sits beside the <h1> in both the empty and
  // populated states; the flow is native-dialog -> inline name field -> confirm/cancel.
  describe('add a game', () => {
    const EXEC = '/home/deck/Games/foo/foo.x86_64';

    beforeEach(() => {
      (window as any).loadkit.pickGameExecutable = vi.fn(async () => EXEC);
      (window as any).loadkit.addManualGame = vi.fn(async () => ({
        ok: true,
        game: { id: 'm1', name: 'foo.x86_64', exec: EXEC },
      }));
    });

    it('is visible in the populated state, beside the header, as a real focusable', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      const button = screen.getByTestId('games-add-button');
      expect(button.getAttribute('data-focusable')).toBe('true');
    });

    it('is visible in the empty state too', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText(/no games found/i));
      expect(screen.getByTestId('games-add-button')).toBeTruthy();
    });

    it('picks an executable, prefills the name field with its basename, and adds it on confirm', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));

      fireEvent.click(screen.getByTestId('games-add-button'));
      await waitFor(() => expect(window.loadkit.pickGameExecutable).toHaveBeenCalledOnce());

      const input = (await screen.findByTestId('games-add-name-input')) as HTMLInputElement;
      expect(input.value).toBe('foo.x86_64');

      fireEvent.click(screen.getByTestId('games-add-confirm'));
      await waitFor(() => expect(window.loadkit.addManualGame).toHaveBeenCalledWith({
        exec: EXEC, name: 'foo.x86_64',
      }));
      // Re-fetches so the new manual tile shows up without a restart (mount call + this one).
      await waitFor(() => expect(window.loadkit.getGameLibrary).toHaveBeenCalledTimes(2));
    });

    it('a custom name is trimmed and sent as-is', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(screen.getByTestId('games-add-button'));
      const input = await screen.findByTestId('games-add-name-input');
      fireEvent.change(input, { target: { value: '  My Cool Game  ' } });
      fireEvent.click(screen.getByTestId('games-add-confirm'));
      await waitFor(() => expect(window.loadkit.addManualGame).toHaveBeenCalledWith({
        exec: EXEC, name: 'My Cool Game',
      }));
    });

    it('pressing Enter in the name field submits, same as clicking Add', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(screen.getByTestId('games-add-button'));
      const input = await screen.findByTestId('games-add-name-input');
      fireEvent.change(input, { target: { value: 'Keyboard Confirmed' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(window.loadkit.addManualGame).toHaveBeenCalledWith({
        exec: EXEC, name: 'Keyboard Confirmed',
      }));
    });

    it('a blank/whitespace-only name is sent as undefined so the backend falls back to the basename', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(screen.getByTestId('games-add-button'));
      const input = await screen.findByTestId('games-add-name-input');
      fireEvent.change(input, { target: { value: '   ' } });
      fireEvent.click(screen.getByTestId('games-add-confirm'));
      await waitFor(() => expect(window.loadkit.addManualGame).toHaveBeenCalledWith({
        exec: EXEC, name: undefined,
      }));
    });

    it('a canceled dialog does nothing: no name field, addManualGame never called', async () => {
      (window as any).loadkit.pickGameExecutable = vi.fn(async () => null);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(screen.getByTestId('games-add-button'));
      await waitFor(() => expect(window.loadkit.pickGameExecutable).toHaveBeenCalledOnce());
      expect(screen.queryByTestId('games-add-name-input')).toBeNull();
      expect(window.loadkit.addManualGame).not.toHaveBeenCalled();
    });

    it('Cancel on the name row closes it without calling addManualGame', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(screen.getByTestId('games-add-button'));
      await screen.findByTestId('games-add-name-input');
      fireEvent.click(screen.getByTestId('games-add-cancel'));
      expect(screen.queryByTestId('games-add-name-input')).toBeNull();
      expect(window.loadkit.addManualGame).not.toHaveBeenCalled();
    });
  });

  describe('remove a manual game', () => {
    const manualGame = (name: string, id: string) => ({
      installed: { appId: id, name, installDir: `/games/${name}`, store: 'manual' as const },
      game: null,
      applicableRecipes: [],
    });

    beforeEach(() => {
      (window as any).loadkit.removeManualGame = vi.fn(async () => undefined);
    });

    it('renders an "Added" badge and offers Remove through its menu', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [manualGame('My Game', 'm1')]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('My Game'));
      expect(screen.getByTestId('game-badge-manual:m1').textContent).toBe('Added');
      fireEvent.contextMenu(screen.getByText('My Game').closest('button')!);
      const remove = screen.getByRole('menuitem', { name: 'Remove' });
      expect(remove).toBeInTheDocument();
    });

    it('does not render a remove control on a non-manual (Steam) tile', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      expect(screen.queryByTestId('game-remove-steam:Dead Space')).toBeNull();
    });

    it('removing calls removeManualGame with the tile\'s appId and re-fetches the library', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [manualGame('My Game', 'm1')]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('My Game'));
      fireEvent.contextMenu(screen.getByText('My Game').closest('button')!);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
      await waitFor(() => expect(window.loadkit.removeManualGame).toHaveBeenCalledWith('m1'));
      // Mount call + the post-remove refresh.
      await waitFor(() => expect(window.loadkit.getGameLibrary).toHaveBeenCalledTimes(2));
    });
  });

  // Task 2 (slice 2): right-click context menu. The menu itself is unit-tested in
  // ContextMenu.test.tsx — these tests only cover how GameTile wires it up: which items appear
  // for which tile, and that selecting one runs the SAME handler the tile's own buttons call
  // (no new launch/details/remove logic lives in the context-menu wiring).
  describe('right-click context menu', () => {
    it('right-clicking a tile opens a menu with role="menu"', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.contextMenu(tile, { clientX: 40, clientY: 60 });
      expect(screen.getByRole('menu')).toBeTruthy();
    });

    it('a manual tile\'s menu has Launch, Details/Fixes, and Remove', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [
        { installed: { appId: 'm1', name: 'My Game', installDir: '/games/My Game', store: 'manual' }, game: null, applicableRecipes: [] },
      ]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('My Game'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      const labels = screen.getAllByRole('menuitem').map((el) => el.textContent);
      expect(labels).toEqual(['Launch', 'Details', 'Pin', 'Remove']);
    });

    it('a non-manual (Steam) tile\'s menu has NO Remove item', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      const labels = screen.getAllByRole('menuitem').map((el) => el.textContent);
      expect(labels).not.toContain('Remove');
      // Dead Space has 1 applicable recipe -> the item names the area, not the empty state.
      // "Details" is now reserved for a game with nothing applicable, where the details screen
      // is the whole answer rather than a route to a recipe.
      expect(labels).toContain('Fixes & mods');
    });

    it('selecting Launch from the menu calls launchGame with that tile\'s entry, and closes the menu', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      fireEvent.click(screen.getByRole('menuitem', { name: 'Launch' }));
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'Dead Space', store: 'steam' }),
      );
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('selecting Remove from a manual tile\'s menu calls removeManualGame and re-fetches, and closes the menu', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [
        { installed: { appId: 'm1', name: 'My Game', installDir: '/games/My Game', store: 'manual' }, game: null, applicableRecipes: [] },
      ]);
      (window as any).loadkit.removeManualGame = vi.fn(async () => undefined);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('My Game'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
      await waitFor(() => expect(window.loadkit.removeManualGame).toHaveBeenCalledWith('m1'));
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('Escape closes the menu', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      expect(screen.getByRole('menu')).toBeTruthy();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('an outside click closes the menu', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      expect(screen.getByRole('menu')).toBeTruthy();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('offers the game page separately without losing the single-fix shortcut', async () => {
      const onOpenGameDetails = vi.fn();
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
      const tile = (await screen.findByText('Dead Space')).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      fireEvent.click(screen.getByRole('menuitem', { name: 'Game details' }));
      expect(onOpenGameDetails).toHaveBeenCalledWith(expect.objectContaining({ installed: expect.objectContaining({ appId: 'Dead Space' }) }));
      expect(onOpenRecipe).not.toHaveBeenCalled();
    });

    it('keyboard Arrow+Enter selects the highlighted item', async () => {
      // Menu order is Launch, Fixes (no Remove — not manual). ArrowDown from the pre-highlighted
      // first item (Launch) lands on the second (Fixes); Enter selects it — opening the recipe
      // rather than launching the game.
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
      fireEvent.keyDown(document, { key: 'ArrowDown' });
      fireEvent.keyDown(document, { key: 'Enter' });
      expect(onOpenRecipe).toHaveBeenCalledOnce();
      expect(window.loadkit.launchGame).not.toHaveBeenCalled();
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });
});

const pick = (select: RegExp, option: string) => {
  fireEvent.click(screen.getByRole('button', { name: select }));
  fireEvent.click(screen.getByRole('button', { name: option }));
};

describe('combined library controls', () => {
  const props = { onOpenRecipe: vi.fn(), onOpenGameDetails: vi.fn(), onLaunch: async () => ({ ok: true }), onBack: vi.fn() };

  it('combines name, store and installation filters without mixing store copies', async () => {
    const owned = { installed: null, game: null, applicableRecipes: [], owned: {
      store: 'epic', appId: 'control', name: 'Control', source: 'live', status: 'connected', lastSyncedAt: null,
    } };
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Control', 0), libraryGame('Other', 0, 'epic'), owned]);
    const { rerender } = render(<Games {...props} query="  CONTROL " />);
    await screen.findByText('2 of 3 games shown');
    pick(/^Store/, 'Epic');
    expect(screen.getByText('1 of 3 games shown')).toBeInTheDocument();
    expect(screen.getByText('Control').closest('button')).toHaveTextContent('Not installed');
    fireEvent.click(screen.getByRole('button', { name: 'Installed' }));
    expect(screen.getByText('No games match your search and filters.')).toBeInTheDocument();
    rerender(<Games {...props} query="" />);
    expect(screen.getByText('Other')).toBeInTheDocument();
    expect(screen.queryByText('Control')).toBeNull();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('retains games on refresh failure and supports retry without clearing filters', async () => {
    const fetch = vi.fn().mockResolvedValueOnce([libraryGame('Control', 0, 'epic')])
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([libraryGame('Control Updated', 0, 'epic')]);
    window.loadkit.getGameLibrary = fetch;
    render(<Games {...props} query="Control" />);
    await screen.findByText('Control');
    pick(/^Store/, 'Epic');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Control')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Control Updated');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: /^Store/ })).toHaveTextContent('Epic');
  });

  it('offers retry after an initial failure and prevents repeat refresh while busy', async () => {
    let finish!: (value: unknown[]) => void;
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    window.loadkit.getGameLibrary = fetch;
    render(<Games {...props} />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Refreshing…' }));
    expect(fetch).toHaveBeenCalledTimes(2);
    finish([libraryGame('Found', 0)]);
    await screen.findByText('Found');
  });
});

it('combines native platform and store filters without treating unknown games as supported', async () => {
  (window as any).loadkit.getGameLibrary = vi.fn(async () => [
    { ...libraryGame('Mac candidate', 0, 'gog'), storeMetadata: { platforms: ['macos'], cover: 'https://images-2.gog-statics.com/test.jpg' } },
    { ...libraryGame('Windows game', 0, 'gog'), storeMetadata: { platforms: ['windows'] } },
    libraryGame('Unverified game', 0, 'epic'),
  ]);
  render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
  await screen.findByText('Mac candidate');
  pick(/^Runs on/, 'Mac');
  expect(screen.getByText('Mac candidate')).toBeInTheDocument();
  expect(screen.queryByText('Windows game')).not.toBeInTheDocument();
  expect(screen.queryByText('Unverified game')).not.toBeInTheDocument();
  expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://images-2.gog-statics.com/test.jpg');
  pick(/^Runs on/, 'Unknown');
  expect(screen.getByText('Unverified game')).toBeInTheDocument();
});

it('latest library failure preserves identities but clears signed guidance before opening a retained card',async()=>{
 const row={...libraryGame('Retained',0),catalogStatus:{mode:'read-only' as const,source:'signed-cache' as const,version:1,issuedAt:0,expiresAt:1,policyFresh:false,refreshing:false,lastCheckedAt:null,nextRefreshAt:null,error:null,errorCode:null,automaticApply:false as const,snapshotVerified:true,freshnessReason:'policy-expired' as const}};
 window.loadkit.getGameLibrary=vi.fn().mockResolvedValueOnce([row]).mockRejectedValue(Error('failed'));const open=vi.fn();
 render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={open} onLaunch={async()=>({ok:true})} onBack={vi.fn()}/>);
 await screen.findByText('Retained');fireEvent.click(screen.getByRole('button',{name:'Refresh'}));await screen.findByRole('alert');fireEvent.click(screen.getByText('Retained').closest('button')!);
 expect(open.mock.calls[0][0]).toMatchObject({catalogStatus:{source:'unavailable'},installed:{name:'Retained'},applicableRecipes:[]});
});
it('metadata continuation failure clears signed rows and stops automatic retries',async()=>{
 vi.useFakeTimers();
 try {
 const row={...libraryGame('Metadata pending',0),storeMetadata:{loading:true},catalogStatus:{mode:'read-only' as const,source:'signed-cache' as const,version:1,issuedAt:0,expiresAt:1,policyFresh:false,refreshing:false,lastCheckedAt:null,nextRefreshAt:null,error:null,errorCode:null,automaticApply:false as const,snapshotVerified:true,freshnessReason:'policy-expired' as const}};
 window.loadkit.getGameLibrary=vi.fn().mockResolvedValueOnce([row]).mockRejectedValue(Error('metadata failed'));const open=vi.fn();
 render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={open} onLaunch={async()=>({ok:true})} onBack={vi.fn()}/>);
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
 expect(screen.getByRole('alert')).toBeTruthy();fireEvent.click(screen.getByText('Metadata pending').closest('button')!);
 expect(open.mock.calls[0][0].catalogStatus.source).toBe('unavailable');await act(async()=>{await vi.advanceTimersByTimeAsync(9000);});expect(window.loadkit.getGameLibrary).toHaveBeenCalledTimes(2);
 } finally {vi.useRealTimers();}
});
it.each(['older failure','older success'] as const)('metadata continuation %s cannot overwrite a newer manual refresh',async older=>{
 vi.useFakeTimers();
 try {
 const row={...libraryGame('Ordered',0),storeMetadata:{loading:true},catalogStatus:{mode:'read-only' as const,source:'signed-cache' as const,version:1,issuedAt:0,expiresAt:1,policyFresh:false,refreshing:false,lastCheckedAt:null,nextRefreshAt:null,error:null,errorCode:null,automaticApply:false as const,snapshotVerified:true,freshnessReason:'policy-expired' as const}};
 let resolve!:(rows:typeof row[])=>void,reject!:(error:Error)=>void;const olderRead=new Promise<typeof row[]>((a,b)=>{resolve=a;reject=b;});
 const next={...row,storeMetadata:{loading:false},catalogStatus:{...row.catalogStatus,version:2}};
 window.loadkit.getGameLibrary=vi.fn().mockResolvedValueOnce([row]).mockReturnValueOnce(olderRead);
 if(older==='older failure')vi.mocked(window.loadkit.getGameLibrary).mockResolvedValueOnce([next]);else vi.mocked(window.loadkit.getGameLibrary).mockRejectedValueOnce(Error('latest failed'));
 const open=vi.fn();render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={open} onLaunch={async()=>({ok:true})} onBack={vi.fn()}/>);
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Refresh'})));
 await act(async()=>{if(older==='older failure')reject(Error('old failed'));else resolve([row]);});
 fireEvent.click(screen.getByText('Ordered').closest('button')!);
 expect(open.mock.calls[0][0].catalogStatus).toMatchObject(older==='older failure'?{source:'signed-cache',version:2}:{source:'unavailable',version:null});
 }finally{vi.useRealTimers();}
});

describe('Games filter bar', () => {
  const renderGames = () => render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);

  it('renders the segmented status, selects, sort and info, and Clear filters only when active', async () => {
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    const status = within(screen.getByRole('group', { name: 'Status' }));
    for (const name of ['All', 'Installed', 'Not installed', 'Has fixes']) expect(status.getByRole('button', { name })).toBeInTheDocument();
    const show = within(screen.getByRole('group', { name: 'Show' }));
    for (const name of ['All', 'Games', 'Mods']) expect(show.getByRole('button', { name })).toBeInTheDocument();
    expect(show.getByRole('button', { name: 'All' }).getAttribute('data-selected')).toBe('true');
    expect(screen.getByRole('button', { name: /Store/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Runs on/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sort/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Not installed' }));
    expect(screen.getByRole('button', { name: 'Not installed' }).getAttribute('data-selected')).toBe('true');
    expect(screen.getByText('No games match your search and filters.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Dead Space')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('the info button opens the platform disclaimer and OK closes it', async () => {
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    expect(screen.queryByText(/Mac availability does not confirm/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About platform labels' }));
    expect(screen.getByText(/Mac availability does not confirm/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/Mac availability does not confirm/)).toBeNull();
  });

  it('Has fixes uses the status map', async () => {
    (window as any).loadkit.onGameStatusesChanged = (cb: (m: unknown) => void) => {
      cb({ 'steam:Dead Space': { needsRepair: false, updateReady: false, unappliedFixes: 1 } });
      return () => undefined;
    };
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Has fixes' }));
    expect(screen.getByText('Dead Space')).toBeInTheDocument();
    expect(screen.queryByText('Unknown')).toBeNull();
  });

  it('an empty library still lands focus on Back', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    renderGames();
    await waitFor(() => expect(screen.getByText('No games found.')).toBeInTheDocument());
    await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('games-back'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });
});

// A bridge whose pinned list only ever changes through its own pushes, like main's.
function pinBridge(initial: string[], opts: { reject?: boolean; hold?: Promise<void> } = {}) {
  let keys = initial;
  const subs = new Set<(k: string[]) => void>();
  const setGamePinned = vi.fn(async (key: string, on: boolean) => {
    if (opts.reject) throw new Error('pin-unavailable');
    keys = on ? [key, ...keys.filter((k) => k !== key)] : keys.filter((k) => k !== key);
    subs.forEach((cb) => cb(keys));
    await opts.hold; // main pushes the shrunk list first, then spends up to seconds on the network send
  });
  Object.assign((window as any).loadkit, {
    getPinnedGames: vi.fn(async () => keys),
    setGamePinned,
    onPinnedGamesChanged: vi.fn((cb: (k: string[]) => void) => { subs.add(cb); cb(keys); return () => subs.delete(cb); }),
  });
  return { setGamePinned };
}

describe('Games pinning', () => {
  const renderGames = () => render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);

  it('the tile menu says Pin and calls setGamePinned, then says Unpin once main reports it pinned', async () => {
    const { setGamePinned } = pinBridge([]);
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    const tile = () => screen.getByText('Dead Space').closest('button')!;
    fireEvent.contextMenu(tile(), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(setGamePinned).toHaveBeenCalledWith('steam:Dead Space', true);
    await waitFor(() => {
      fireEvent.contextMenu(tile(), { clientX: 10, clientY: 10 });
      expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }));
    expect(setGamePinned).toHaveBeenLastCalledWith('steam:Dead Space', false);
  });

  it('a pinned tile starts out offering Unpin (memoised tile follows the pinned prop)', async () => {
    pinBridge(['steam:Unknown']);
    renderGames();
    await waitFor(() => expect(screen.getByText('Unknown')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByText('Unknown').closest('button')!, { clientX: 10, clientY: 10 });
    expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
  });

  it('shows a short notice, and keeps the menu state, when main refuses the pin', async () => {
    pinBridge([], { reject: true });
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    const tile = screen.getByText('Dead Space').closest('button')!;
    fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(await screen.findByText("Couldn't pin right now")).toBeInTheDocument();
    fireEvent.contextMenu(tile, { clientX: 10, clientY: 10 });
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeInTheDocument();
  });

  it('the Pinned segment shows only pinned games', async () => {
    pinBridge(['steam:Unknown']);
    renderGames();
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Pinned' }));
    expect(screen.queryByText('Dead Space')).toBeNull();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('unpinning the only pinned game under the Pinned filter hands focus to the Pinned segment before the request finishes', async () => {
    let release!: () => void;
    pinBridge(['steam:Unknown'], { hold: new Promise<void>((r) => { release = r; }) });
    renderGames();
    await waitFor(() => expect(screen.getByText('Unknown')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Pinned' }));
    vi.mocked(setFocus).mockClear();
    fireEvent.contextMenu(screen.getByText('Unknown').closest('button')!, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }));
    await waitFor(() => expect(setFocus).toHaveBeenCalledWith('games-bar::status::pinned'));
    expect(screen.queryByText('Unknown')).toBeNull();
    vi.mocked(setFocus).mockClear();
    await act(async () => { release(); });
    expect(setFocus).not.toHaveBeenCalled();
  });
});
