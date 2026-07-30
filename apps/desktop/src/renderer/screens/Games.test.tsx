import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Games } from './Games';

// Real focus system, same as every other screen test in this suite (FocusableTile.test.tsx,
// Library.nav.test.tsx, ...) — Games builds its own focusable tiles rather than reusing
// Grid/FocusableTile (those are typed directly to AppEntry, not LibraryGame), but it uses the
// same Norigin useFocusable() hook, which throws if init() hasn't run.
init({ debug: false, visualDebug: false });

const libraryGame = (name: string, recipeCount: number) => ({
  installed: { appId: name, name, installDir: `/games/${name}`, store: 'steam' as const, libraryPath: '/games' },
  game: recipeCount ? { id: 'ds', name, art: {}, recipes: [] } : null,
  applicableRecipes: Array.from({ length: recipeCount }, (_, i) => ({
    id: `r${i}`, title: `Recipe ${i}`, problem: 'p', steps: [],
    appliesTo: ['steamdeck-lcd'], provenance: [], verifiedOn: [],
  })),
});

beforeEach(() => {
  (window as any).loadkit = {
    getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1), libraryGame('Unknown', 0)]),
  };
});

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

  it('shows an empty state when no games are installed', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    render(<Games onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/no installed games/i)).toBeTruthy());
  });

  it('activating a tile with recipes opens the first applicable recipe', async () => {
    const onOpenRecipe = vi.fn();
    render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
    fireEvent.click(tile);
    expect(onOpenRecipe).toHaveBeenCalledOnce();
    expect(onOpenRecipe).toHaveBeenCalledWith(expect.objectContaining({ id: 'r0' }));
  });

  it('does not fire onOpenRecipe for a tile with no applicable recipes', async () => {
    const onOpenRecipe = vi.fn();
    render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    const tile = (await waitFor(() => screen.getByText('Unknown'))).closest('button')!;
    fireEvent.click(tile);
    expect(onOpenRecipe).not.toHaveBeenCalled();
  });

  it('expands a tile with more than one applicable recipe instead of guessing which one', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Dead Space', 2)]);
    const onOpenRecipe = vi.fn();
    render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
    fireEvent.click(tile);
    // Activating a 2-recipe tile must NOT guess by opening applicableRecipes[0] — it presents
    // both choices instead.
    expect(onOpenRecipe).not.toHaveBeenCalled();
    expect(await screen.findByText('Recipe 0')).toBeTruthy();
    expect(screen.getByText('Recipe 1')).toBeTruthy();
  });

  it('reaches and opens the SECOND recipe from an expanded tile', async () => {
    (window as any).loadkit.getGameLibrary = vi.fn(async () => [libraryGame('Dead Space', 2)]);
    const onOpenRecipe = vi.fn();
    render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
    fireEvent.click(tile);
    const second = await screen.findByText('Recipe 1');
    fireEvent.click(second);
    expect(onOpenRecipe).toHaveBeenCalledOnce();
    expect(onOpenRecipe).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
  });

  it('still opens the single applicable recipe directly, with exactly one available', async () => {
    const onOpenRecipe = vi.fn();
    render(<Games onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
    const tile = (await waitFor(() => screen.getByText('Dead Space'))).closest('button')!;
    fireEvent.click(tile);
    expect(onOpenRecipe).toHaveBeenCalledOnce();
    expect(onOpenRecipe).toHaveBeenCalledWith(expect.objectContaining({ id: 'r0' }));
    expect(screen.queryByText('Recipe 0')).toBeNull();
  });
});
