import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init, setFocus, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { LibraryGame, RecipeEntry } from '@shared/types';
import { GameDetails } from './GameDetails';

// Real focus system, same as every other screen test in this suite — useFocusable() throws if
// init() hasn't run.
init({ debug: false, visualDebug: false });

const recipe = (over: Partial<RecipeEntry> & { id: string }): RecipeEntry => ({
  title: `Recipe ${over.id}`,
  category: 'fix',
  riskClass: 'standard',
  steps: [],
  appliesTo: ['steamdeck-lcd'],
  provenance: [],
  verifiedOn: [],
  ...over,
});

const game = (recipes: RecipeEntry[]): LibraryGame => ({
  installed: {
    appId: '47780', name: 'Dead Space 2', installDir: '/games/Dead Space 2', store: 'steam',
  },
  game: { id: 'ds2', name: 'Dead Space 2', art: {}, recipes: [] },
  applicableRecipes: recipes,
});

beforeEach(() => {
  (window as any).loadkit = {
    recipeApplyStatus: vi.fn(async () => ({ applied: false, updatedUpstream: false })),
  };
});

describe('GameDetails', () => {
  // The on-device failure (Steam Machine, 0.1.25, Dead Space 2 details): nothing focused on
  // mount and no registered root, so the D-pad was dead on exactly the screen the pass tests.
  describe('focus', () => {
    const focusedEl = () => document.querySelector('.is-focused');

    it('focuses the first fix row on mount', async () => {
      render(<GameDetails entry={game([recipe({ id: 'a' }), recipe({ id: 'b' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      await waitFor(() => expect(focusedEl()).toBeTruthy());
      expect(focusedEl()!.textContent).toContain('Recipe a');
    });

    it('with no recipes, focuses Play; with no Play either, Back', async () => {
      const { unmount } = render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      await waitFor(() => expect(focusedEl()?.textContent).toBe('Play'));
      unmount();
      render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      await waitFor(() => expect(focusedEl()?.textContent).toBe('Back'));
    });

    it('registers a real root under the key its children are grouped by, and nothing node-less', async () => {
      render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      await waitFor(() => expect(focusedEl()).toBeTruthy());
      expect(doesFocusableExist('game-details-root')).toBe(true);
      expect(doesFocusableExist('game-details')).toBe(false);
      expect(nodelessFocusableKeys()).toEqual([]);
    });

    it('recovers from a lost focus through its root — the exact on-device state (mutation-checked: drop forceFocus and this fails)', async () => {
      render(<GameDetails entry={game([recipe({ id: 'a' }), recipe({ id: 'b' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      await waitFor(() => expect(focusedEl()).toBeTruthy());
      setFocus('no-such-component');
      await waitFor(() => expect(focusedEl()).toBeNull());
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await waitFor(() => expect(focusedEl()).toBeTruthy());
    });
  });

  it('groups fixes and patches together, and mods separately', async () => {
    render(<GameDetails
      entry={game([
        recipe({ id: 'a', category: 'fix', title: 'Stop the stutter', problem: 'stutters' }),
        recipe({ id: 'b', category: 'patch', title: 'MarkerPatch' }),
        recipe({ id: 'c', category: 'mod', title: 'Nicer textures' }),
      ])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByText('Fixes and patches')).toBeTruthy();
    expect(screen.getByText('Mods')).toBeTruthy();
    expect(screen.getByText('Stop the stutter')).toBeTruthy();
    expect(screen.getByText('MarkerPatch')).toBeTruthy();
    expect(screen.getByText('Nicer textures')).toBeTruthy();
  });

  it('omits a section that has nothing in it', () => {
    render(<GameDetails entry={game([recipe({ id: 'a', category: 'fix', problem: 'p' })])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Fixes and patches')).toBeTruthy();
    expect(screen.queryByText('Mods')).toBeNull();
  });

  // Zero recipes is a NORMAL state. A blank panel reads as a failure to load; naming the game
  // reads as an answer to the question the user asked.
  it('shows a named empty state rather than a blank panel', () => {
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText(/no fixes, patches or mods for Dead Space 2/i)).toBeTruthy();
  });

  // Same contract as KNOWN_STEP_KINDS: the backend deploys independently, so a newer category
  // WILL reach an older binary. Dropping it would leave a user believing they had seen
  // everything that applies to their game.
  it('renders an unknown category as "needs a newer version" instead of dropping it', () => {
    render(<GameDetails entry={game([recipe({ id: 'x', category: 'shader-pack', title: 'Ray tracing' })])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Ray tracing')).toBeTruthy();
    expect(screen.getByText(/needs a newer version of Loadkit \(shader-pack\)/i)).toBeTruthy();
  });

  it('badges a drm-adjacent recipe so the risk is legible before it is opened', () => {
    render(<GameDetails entry={game([recipe({ id: 'x', category: 'patch', riskClass: 'drm-adjacent' })])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('DRM')).toBeTruthy();
  });

  it('does not badge a standard recipe', () => {
    render(<GameDetails entry={game([recipe({ id: 'x', category: 'patch' })])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByText('DRM')).toBeNull();
  });

  it('opens a recipe with the installDir and gameKey the apply engine needs', () => {
    const onOpenRecipe = vi.fn();
    render(<GameDetails entry={game([recipe({ id: 'a', problem: 'p' })])}
      onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Recipe a').closest('button')!);
    expect(onOpenRecipe).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a' }),
      // The SAME store:appId composite the tile and the apply journal already use.
      { installDir: '/games/Dead Space 2', gameKey: 'steam:47780' },
    );
  });

  it('shows the install dir, so a user with two copies knows which one changes', () => {
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('/games/Dead Space 2')).toBeTruthy();
  });

  it('renders a fix\'s problem line and omits it for a mod that has none', () => {
    render(<GameDetails
      entry={game([
        recipe({ id: 'a', category: 'fix', problem: 'Corpses fly across the room' }),
        recipe({ id: 'b', category: 'mod', title: 'Texture pack' }),
      ])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Corpses fly across the room')).toBeTruthy();
    // The mod row exists but carries no problem line.
    const modRow = screen.getByText('Texture pack').closest('button')!;
    expect(modRow.textContent).not.toMatch(/Corpses/);
  });

  describe('applied state', () => {
    it('badges a recipe the journal reports as applied', async () => {
      (window as any).loadkit.recipeApplyStatus =
        vi.fn(async () => ({ applied: true, updatedUpstream: false }));
      render(<GameDetails entry={game([recipe({ id: 'a', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(await screen.findByText('Applied')).toBeTruthy();
    });

    it('warns when the recipe changed upstream after it was applied', async () => {
      (window as any).loadkit.recipeApplyStatus =
        vi.fn(async () => ({ applied: true, updatedUpstream: true }));
      render(<GameDetails entry={game([recipe({ id: 'a', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(await screen.findByText(/Updated since you applied it/i)).toBeTruthy();
    });

    // The list of what is AVAILABLE is useful even when we cannot say what has been applied.
    // A failed journal read must cost the badge, not the screen.
    it('still lists recipes when the journal read rejects', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => { throw new Error('nope'); });
      render(<GameDetails entry={game([recipe({ id: 'a', title: 'Still here', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('Still here')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText('Applied')).toBeNull());
    });

    it('still lists recipes when the IPC is missing entirely (older main process)', () => {
      (window as any).loadkit = {};
      render(<GameDetails entry={game([recipe({ id: 'a', title: 'Still here', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('Still here')).toBeTruthy();
    });
  });

  it('calls onLaunch with the entry when Play is pressed', () => {
    const onLaunch = vi.fn();
    const entry = game([]);
    render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} />);
    fireEvent.click(screen.getByText('Play'));
    expect(onLaunch).toHaveBeenCalledWith(entry);
  });

  it('calls onBack from the Back control', () => {
    const onBack = vi.fn();
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={onBack} />);
    fireEvent.click(screen.getByText('Back'));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
