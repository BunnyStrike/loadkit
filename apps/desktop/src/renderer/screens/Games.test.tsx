import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { InstalledGame } from '@shared/types';
import { Games } from './Games';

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
    id: `r${i}`, title: `Recipe ${i}`, problem: 'p', steps: [],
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
  it('lists every installed game, including ones with no catalog row', async () => {
    render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Dead Space')).toBeTruthy());
    expect(screen.getByText('Unknown')).toBeTruthy();
  });

  it('shows a fix count for a game with applicable recipes', async () => {
    render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/1 fix/i)).toBeTruthy());
  });

  it('shows an honest empty state for a game with nothing known', async () => {
    render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/nothing known/i)).toBeTruthy());
  });

  it('shows an empty state when no games are installed, mentioning both Steam and Epic', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/no installed games/i)).toBeTruthy());
    expect(screen.getByText(/Steam/)).toBeTruthy();
    expect(screen.getByText(/Epic/)).toBeTruthy();
  });

  describe('primary action launches', () => {
    it('activating a tile calls launchGame with that tile\'s installed entry (not onOpenRecipe)', async () => {
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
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
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Unknown'))).closest('button')!;
      fireEvent.click(tile);
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'Unknown', store: 'steam' }),
      );
    });

    it('degrades quietly (no throw) when launchGame resolves ok:false', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => ({ ok: false, reason: 'open-failed' }));
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      expect(() => fireEvent.click(tile)).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });

    it('degrades quietly (no throw) when launchGame itself rejects', async () => {
      (window as any).loadkit.launchGame = vi.fn(async () => { throw new Error('boom'); });
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
      expect(() => fireEvent.click(tile)).not.toThrow();
      expect(await screen.findByText(/couldn.?t launch/i)).toBeTruthy();
    });
  });

  describe('secondary action opens details/recipes', () => {
    it('opens the single applicable recipe directly from the Details button', async () => {
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(detailsButton('steam', 'Dead Space'));
      expect(onOpenRecipe).toHaveBeenCalledOnce();
      expect(onOpenRecipe).toHaveBeenCalledWith(expect.objectContaining({ id: 'r0' }));
      expect(window.loadkit.launchGame).not.toHaveBeenCalled();
    });

    it('does not fire onOpenRecipe from Details when there are no applicable recipes', async () => {
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Unknown'));
      fireEvent.click(detailsButton('steam', 'Unknown'));
      expect(onOpenRecipe).not.toHaveBeenCalled();
    });

    it('expands Details into a choice list for a tile with more than one applicable recipe', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Dead Space', 2)]);
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(detailsButton('steam', 'Dead Space'));
      // Must NOT guess by opening applicableRecipes[0] — it presents both choices instead.
      expect(onOpenRecipe).not.toHaveBeenCalled();
      expect(await screen.findByText('Recipe 0')).toBeTruthy();
      expect(screen.getByText('Recipe 1')).toBeTruthy();
    });

    it('reaches and opens the SECOND recipe from an expanded Details list', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Dead Space', 2)]);
      const onOpenRecipe = vi.fn();
      render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      fireEvent.click(detailsButton('steam', 'Dead Space'));
      const second = await screen.findByText('Recipe 1');
      fireEvent.click(second);
      expect(onOpenRecipe).toHaveBeenCalledOnce();
      expect(onOpenRecipe).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
    });
  });

  describe('per-tile source badge', () => {
    it('renders a Steam badge for a Steam-sourced entry', async () => {
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      await waitFor(() => screen.getByText('Dead Space'));
      expect(screen.getByTestId('game-badge-steam:Dead Space').textContent).toBe('Steam');
    });

    it('renders an Epic badge for an Epic-sourced entry', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Control', 1, 'epic')]);
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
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
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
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
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      const epicTile = (await waitFor(() => screen.getByText('Epic Copy'))).closest('button')!;
      fireEvent.click(epicTile);
      expect(window.loadkit.launchGame).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'shared-id', store: 'epic' }),
      );
    });
  });

  describe('initial focus (the exact hardware regression: nothing focused, arrow keys no-op)', () => {
    it('focuses the grid once the scan resolves with games installed', async () => {
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      await waitFor(() => expect(setFocus).toHaveBeenCalledWith('games-grid'));
      expect(setFocus).not.toHaveBeenCalledWith('games-back');
    });

    it('focuses the Back button directly, not the root, once the scan resolves with no games', async () => {
      (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
      render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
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
});
