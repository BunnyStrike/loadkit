import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { InstalledGame } from '@shared/types';
import { Games } from './Games';
import { nodelessFocusableKeys } from '../input/navTrace';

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
  (window as any).loadkit = {
    getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1), libraryGame('Unknown', 0)]),
    launchGame: vi.fn(async () => ({ ok: true })),
  };
  vi.mocked(setFocus).mockClear();
});

// Every tile's Details button is labeled identically ("Details"), so tests that need ONE tile's
// button scope the query to that tile's own testid rather than screen.getByText('Details') (which
// would throw on more than one match) — `game-details-<store>:<appId>` mirrors the composite key
// GamesGrid/GameTile use everywhere else in this screen.
const detailsButton = (store: InstalledGame['store'], appId: string) =>
  screen.getByTestId(`game-details-${store}:${appId}`);

describe('Games', () => {
  it('a store-game library registers NO node-less focusable — the Remove overlay is only a focusable when it is rendered', async () => {
    // Steam Machine, 0.1.23, 164 games: every non-manual tile registered a Remove focusable
    // with no DOM node (layout 0,0, no ring). UP from the top row landed on one and the D-pad
    // was dead. Mutation-checked: restore the hook inside GameTile and this fails.
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [
      libraryGame('Dead Space', 1, 'steam'), libraryGame('Alan Wake 2', 0, 'epic'), libraryGame('Mine', 0, 'manual'),
    ]);
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Alan Wake 2')).toBeInTheDocument());
    expect(nodelessFocusableKeys()).toEqual([]);
    // The manual tile's Remove button is a real, rendered focusable.
    expect(screen.getByTestId('game-remove-manual:Mine')).toBeInTheDocument();
    expect(screen.queryByTestId('game-remove-steam:Dead Space')).toBeNull();
  });

  it('lists every installed game, including ones with no catalog row', async () => {
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeTruthy());
    expect(screen.getByText('Unknown')).toBeTruthy();
  });

  it('shows a fix count for a game with applicable recipes', async () => {
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/1 fix/i)).toBeTruthy());
  });

  it('shows an honest empty state for a game with nothing known', async () => {
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/nothing known/i)).toBeTruthy());
  });

  it('shows an empty state when no games are installed, mentioning both Steam and Epic', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/no installed games/i)).toBeTruthy());
    expect(screen.getByText(/Steam/)).toBeTruthy();
    expect(screen.getByText(/Epic/)).toBeTruthy();
  });

  describe('primary action launches', () => {
    it('activating a tile calls launchGame with that tile\'s installed entry (not onOpenRecipe)', async () => {
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      fireEvent.click(tile);
      expect(window.loadkit.launchGame).toHaveBeenCalledOnce();
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'Dead Space', store: 'steam' }),
      );
      // The recipe/details path is no longer the primary action — it must NOT fire on the
      // plain tile click, even though this game has exactly one applicable recipe.
      expect(onOpenRecipe).not.toHaveBeenCalled();
    });

    it('launches even for a tile with zero applicable recipes (launch and "has fixes" are independent)', async () => {
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Unknown'))).closest('button')!;
      fireEvent.click(tile);
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'Unknown', store: 'steam' }),
      );
    });

    it('degrades quietly (no throw) when launchGame resolves ok:false', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => ({ ok: false, reason: 'open-failed' }));
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      expect(() => fireEvent.click(tile)).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });

    it('degrades quietly (no throw) when launchGame itself rejects', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => { throw new Error('boom'); });
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      expect(() => fireEvent.click(tile)).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });
  });

  describe('secondary action opens details/recipes', () => {
    it('opens the single applicable recipe directly from the Details button', async () => {
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(detailsButton('steam', 'Dead Space'));
      expect(onOpenRecipe).toHaveBeenCalledOnce();
      // Second arg is the apply-engine context (installDir/gameKey) threaded from this tile's
      // own InstalledGame — RecipeView needs it and has no other way to reach it.
      expect(onOpenRecipe).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'r0' }),
        { installDir: '/games/Dead Space', gameKey: 'steam:Dead Space' },
      );
      expect(window.loadkit.launchGame).not.toHaveBeenCalled();
    });

    // Was "does not fire onOpenRecipe" — that assertion passed even while the button did
    // NOTHING AT ALL, which is exactly what it used to do (`if (count === 0) return;`). A game
    // with no recipes is the case a user is most likely to be asking about, so the button must
    // now go somewhere and the test has to say where.
    it('opens the game details screen from Details when there are no applicable recipes', async () => {
      const onOpenRecipe = vi.fn();
      const onOpenGameDetails = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Unknown'));
      fireEvent.click(detailsButton('steam', 'Unknown'));
      expect(onOpenRecipe).not.toHaveBeenCalled();
      expect(onOpenGameDetails).toHaveBeenCalledOnce();
      expect(onOpenGameDetails).toHaveBeenCalledWith(
        expect.objectContaining({ installed: expect.objectContaining({ name: 'Unknown' }) }),
      );
    });

    // Replaces the old inline choice-list picker, which the per-game details screen supersedes:
    // it groups by category, shows applied state, and has a real answer at zero recipes. Two
    // ways to list the same recipes would only drift.
    it('opens the game details screen for a tile with more than one applicable recipe', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Dead Space', 2)]);
      const onOpenRecipe = vi.fn();
      const onOpenGameDetails = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(detailsButton('steam', 'Dead Space'));
      // Still must NOT guess by opening applicableRecipes[0] — that silently stranded every
      // recipe past the first, which is the bug this path was built to avoid.
      expect(onOpenRecipe).not.toHaveBeenCalled();
      expect(onOpenGameDetails).toHaveBeenCalledOnce();
      expect(onOpenGameDetails).toHaveBeenCalledWith(
        expect.objectContaining({
          installed: expect.objectContaining({ name: 'Dead Space' }),
          applicableRecipes: expect.arrayContaining([
            expect.objectContaining({ id: 'r0' }),
            expect.objectContaining({ id: 'r1' }),
          ]),
        }),
      );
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
      fireEvent.click(epicTile);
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
      await waitFor(() => screen.getByText(/no installed games/i));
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

    it('renders an "Added" badge and a real-focusable remove control for a manual tile', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [manualGame('My Game', 'm1')]);
      render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('My Game'));
      expect(screen.getByTestId('game-badge-manual:m1').textContent).toBe('Added');
      const remove = screen.getByTestId('game-remove-manual:m1');
      expect(remove.getAttribute('data-focusable')).toBe('true');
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
      fireEvent.click(screen.getByTestId('game-remove-manual:m1'));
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
      expect(labels).toEqual(['Launch', 'Details', 'Remove']);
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
