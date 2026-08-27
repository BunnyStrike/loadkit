import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Games } from './Games';

// Companion to Games.test.tsx, which mocks `setFocus` (a no-op) so its assertions can check
// "which focus key was targeted" without depending on jsdom's zero-size layout engine. That mock
// means GameTile's real `onFocus` never fires there, so it can't prove the useFocusScroll wiring
// (added so this hand-built grid centers the same way FocusableTile/Library does) is safe under
// jsdom. This file uses the REAL Norigin module — same split as Library.test.tsx (mocked) vs.
// Library.nav.test.tsx (real focus graph) — so a tile gets a genuine Norigin focus event and
// GameTile's `onFocus: centerOnFocus` path actually runs.
init({ debug: false });

const libraryGame = (name: string, recipeCount: number) => ({
  installed: { appId: name, name, installDir: `/games/${name}`, store: 'steam' as const, libraryPath: '/games' },
  game: recipeCount ? { id: 'ds', name, art: {}, recipes: [] } : null,
  applicableRecipes: Array.from({ length: recipeCount }, (_, i) => ({
    id: `r${i}`, title: `Recipe ${i}`, category: 'fix', riskClass: 'standard', problem: 'p', steps: [],
    appliesTo: ['steamdeck-lcd'], provenance: [], verifiedOn: [],
  })),
});

const focusedTile = () => document.querySelector('.is-focused[data-focusable="true"]');

describe('Games keyboard focus (real Norigin focus graph)', () => {
  it('real-focuses the first tile on mount and does not throw while centering under jsdom', async () => {
    (window as any).loadkit = {
      getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1), libraryGame('Control', 1)]),
    };
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    // If GameTile's useFocusScroll wiring threw during the real onFocus callback, this focus
    // resolution would never land (and/or the render would blow up) — reaching a real
    // `.is-focused` tile is the proof the centering path is safe under jsdom, same as
    // FocusableTile.test.tsx's "does not throw when centering under jsdom" assertion.
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    expect(focusedTile()!.textContent).toContain('Dead Space');
  });
});
