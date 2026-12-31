import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { init, setFocus, doesFocusableExist, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { createStore, getDefaultStore, Provider } from 'jotai';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { LibraryGame, GameLibraryEntry, RecipeEntry, ReadOnlyRecipe, GameCatalogStatus } from '@shared/types';
import { TIP_PANEL_TITLE } from '@shared/submission';
import { GameDetails } from './GameDetails';
import { platformAtom } from '../input/inputMode';
import { dispatchTab, pushTabHandler } from '../input/tabHandlers';
import { mockedLoadkit } from '../test-utils/loadkit';

// Real focus system, same as every other screen test in this suite — useFocusable() throws if
// init() hasn't run.
init({ debug: false, visualDebug: false });

const signedStatus = (over: Partial<GameCatalogStatus> = {}): GameCatalogStatus => ({ mode:'read-only',source:'signed-cache',version:1,issuedAt:0,expiresAt:1,policyFresh:false,refreshing:false,lastCheckedAt:null,nextRefreshAt:null,error:null,errorCode:null,automaticApply:false,snapshotVerified:true,freshnessReason:'policy-expired',...over });
const readonlyRecipe = (over: Partial<ReadOnlyRecipe> & {id:string}): ReadOnlyRecipe => ({ title:'Read-only guide',category:'fix',riskClass:'standard',problem:'',introText:'',prerequisitesText:'',caveatsText:'',appliesTo:[],provenance:[],verifiedOn:[],steps:[],downloads:[],automaticApply:false,...over });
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

const epicGame = (recipes: RecipeEntry[]): LibraryGame => ({
  installed: { appId: 'aw2', name: 'Alan Wake 2', installDir: '/games/aw2', store: 'epic' },
  game: { id: 'aw2', name: 'Alan Wake 2', art: {}, recipes: [] },
  applicableRecipes: recipes,
});

beforeEach(() => {
  window.localStorage.clear();
  (window as any).loadkit = {
    launchProfile: {
      view: vi.fn(async () => ({ installationId: 'i', effective: {}, userLayer: null, toggles: [], editable: true,
        runners: [{ id: 'ge', label: 'GE-Proton10-4', capabilities: [], interim: false, current: true, downgrade: false }] })),
      setUser: vi.fn(async () => ({ ok: false, code: 'unavailable', message: '' })),
    },
    recipeApplyStatus: vi.fn(async () => ({ applied: false, installState: 'not-installed', removedSinceApplied: false, updatedUpstream: false })),
    gameInstall: { get: vi.fn(async () => null), start: vi.fn(), retry: vi.fn(), cancel: vi.fn(), onChanged: vi.fn(() => () => {}) },
  };
});

describe('GameDetails', () => {
  // The on-device failure (Steam Machine, 0.1.25, Dead Space 2 details): nothing focused on
  // mount and no registered root, so the D-pad was dead on exactly the screen the pass tests.
  describe('focus', () => {
    const focusedEl = () => document.querySelector('.is-focused');

    it('focuses the first fix row on mount', async () => {
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a' }), recipe({ id: 'b' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      await waitFor(() => expect(focusedEl()).toBeTruthy());
      await waitFor(() => expect(focusedEl()!.textContent).toContain('Recipe a'));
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
      await waitFor(() => expect(doesFocusableExist('game-details-root')).toBe(true));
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
    render(<GameDetails tab="fixes"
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
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', category: 'fix', problem: 'p' })])}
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
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'x', category: 'shader-pack', title: 'Ray tracing' })])}
      onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Ray tracing')).toBeTruthy();
    expect(screen.getByText(/needs a newer version of Loadkit \(shader-pack\)/i)).toBeTruthy();
  });

  it('badges a drm-adjacent recipe so the risk is legible before it is opened', () => {
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'x', category: 'patch', riskClass: 'drm-adjacent' })])}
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
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', problem: 'p' })])}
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
    render(<GameDetails tab="fixes"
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
        vi.fn(async () => ({ applied: true, installState: 'installed', removedSinceApplied: false, updatedUpstream: false }));
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(await screen.findByText('Installed')).toBeTruthy();
    });

    it('warns when the recipe changed upstream after it was applied', async () => {
      (window as any).loadkit.recipeApplyStatus =
        vi.fn(async () => ({ applied: true, installState: 'installed', removedSinceApplied: false, updatedUpstream: true }));
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(await screen.findByText(/Updated since you applied it/i)).toBeTruthy();
    });

    // The list of what is AVAILABLE is useful even when we cannot say what has been applied.
    // A failed journal read must cost the badge, not the screen.
    it('still lists recipes when the journal read rejects', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => { throw new Error('nope'); });
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', title: 'Still here', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('Still here')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText('Applied')).toBeNull());
    });

    it('still lists recipes when the IPC is missing entirely (older main process)', () => {
      (window as any).loadkit = {};
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', title: 'Still here', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('Still here')).toBeTruthy();
    });

    it.each([
      ['not-installed', false, 'Not installed'],
      ['partial', false, 'Partly installed'],
      ['not-installed', true, 'Removed since applied'],
    ] as const)('shows %s disk state as %s', async (installState, removedSinceApplied, label) => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({
        applied: false, installState, removedSinceApplied, updatedUpstream: false,
      }));
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a', problem: 'p' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(await screen.findByText(label)).toBeTruthy();
    });
  });

  it('shows per-game automatic fixes on by default and persists turning it off', () => {
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: /automatic fixes: on/i });
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /automatic fixes: off/i })).toBeTruthy();
    expect(window.localStorage.getItem('loadkit:auto-apply:steam:47780')).toBe('off');
  });

  it('calls onLaunch with the entry when Play is pressed', () => {
    const onLaunch = vi.fn();
    const entry = game([]);
    render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} />);
    fireEvent.click(screen.getByText('Play'));
    expect(onLaunch).toHaveBeenCalledWith(entry);
  });

  // The Games tile showed "A fix could not be applied - the game launched anyway."; this Play
  // discarded the result, so the same failure was silent here.
  it('shows the one-line notice when the game launched but a fix could not be applied', async () => {
    const onLaunch = vi.fn(async () => ({ ok: true, notice: 'A fix could not be applied - the game launched anyway.' }));
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} />);
    fireEvent.click(screen.getByText('Play'));
    expect(await screen.findByText('A fix could not be applied - the game launched anyway.')).toBeInTheDocument();
  });

  it('calls onBack from the Back control', () => {
    const onBack = vi.fn();
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={onBack} />);
    fireEvent.click(screen.getByText('Back'));
    expect(onBack).toHaveBeenCalledOnce();
  });

  // The tip entry point (LOAD user-submissions Task 10). The headline behaviour is that it does
  // NOT depend on recipe count: a game with nothing on it is exactly the one a user is most
  // likely to be asking about, and the tip button is the reason that screen is worth opening.
  describe('the tip button', () => {
    const stubSubmission = () => {
      const send = vi.fn(async () => ({ ok: true }));
      (window as any).loadkit.submission = { context: vi.fn(async () => null), send };
      return send;
    };

    it('renders with no recipes at all', () => {
      render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText(TIP_PANEL_TITLE)).toBeTruthy();
    });

    it('renders with recipes, and with no Play either', () => {
      const { unmount } = render(<GameDetails entry={game([recipe({ id: 'a' }), recipe({ id: 'b' })])}
        onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      expect(screen.getByText(TIP_PANEL_TITLE)).toBeTruthy();
      unmount();
      render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText(TIP_PANEL_TITLE)).toBeTruthy();
    });

    it('opens the tip form on the game it was pressed from, and closes back to the screen', async () => {
      stubSubmission();
      render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      fireEvent.click(screen.getByTestId('game-details-tip'));
      expect(await screen.findByText(/About Dead Space 2/)).toBeTruthy();
      // The panel replaces this screen's content rather than layering over it.
      expect(screen.queryByText('Back')).toBeNull();
      fireEvent.click(screen.getByTestId('tip-cancel'));
      await waitFor(() => expect(screen.getByText('Back')).toBeTruthy());
    });

    // The panel is on the details screen of ONE game, so the launcher it reports is that game's
    // store - never how Loadkit itself was started.
    it('asks main for the context of the launcher THIS game came from', async () => {
      stubSubmission();
      render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      fireEvent.click(screen.getByTestId('game-details-tip'));
      await waitFor(() => expect((window as any).loadkit.submission.context).toHaveBeenCalledWith('steam'));
    });
  });
});

describe('GameDetails tabs', () => {
  it('opens a game guide and returns to that same game with visible focus', async () => {
    (window as any).loadkit.getGuides = vi.fn(async () => ({ source: 'live', guides: [{
      slug: 'ds2-setup', title: 'Get Dead Space 2 running', summary: 'Setup', body: 'Guide body', gameId: '7', gameSlug: 'ds2',
    }] }));
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Guides' }));
    fireEvent.click(await screen.findByText('Get Dead Space 2 running'));
    expect(screen.getByText('Guide body')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dead Space 2' }));
    expect(screen.getByRole('heading', { name: 'Dead Space 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText('Guide body')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guides' })).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  // A game with no catalog match has no benchmark target, so it has exactly one panel — and a
  // one-tab strip is a label pretending to be a control. This is the common case for anything
  // Loadkit has not catalogued, so it is the default, not an edge case.
  const uncatalogued = (recipes: RecipeEntry[]): LibraryGame => ({ ...game(recipes), game: null });
  const tabLabels = () => Array.from(document.querySelectorAll('nav[aria-label="Game sections"] button')).map((b) => b.textContent);

  it('shows no tab row for a game with no fixes and no catalog entry (only Overview has anything)', () => {
    render(<GameDetails entry={uncatalogued([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(tabLabels()).toEqual([]);
    expect(screen.getByText('Installed and ready to play.')).toBeInTheDocument();
  });

  it('an uncatalogued game that has recipes gets a Fixes tab, and a deep link makes it current', () => {
    render(<GameDetails tab="fixes" entry={uncatalogued([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(tabLabels()).toEqual(['Overview', 'Fixes1']);
    expect(screen.getByRole('button', { name: /^Fixes/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Recipe a')).toBeInTheDocument();
  });

  it('offers Overview, Fixes, Benchmark and Guides, with the fix count beside Fixes (no Settings without launch settings)', () => {
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(tabLabels()).toEqual(['Overview', 'Fixes1', 'Benchmark', 'Guides']);
    expect(screen.getByTestId('game-tab-count-fixes')).toHaveTextContent('1');
    expect(screen.queryByRole('button', { name: 'Mods' })).toBeNull();
  });

  it('opens on Overview every time', () => {
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText('Recipe a')).toBeNull();
    expect(screen.getByText('Installed and ready to play.')).toBeInTheDocument();
  });

  it('a deep link opens on the Fixes tab', () => {
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^Fixes/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Recipe a')).toBeInTheDocument();
  });

  it('a deep link to a tab the game does not have falls back to Overview', () => {
    render(<GameDetails tab="mods" entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows the Mods tab, with its count, only when the mods feature provides mods', () => {
    const mods = { count: 3, renderTab: () => <p>Mods panel</p>, renderOverviewCard: () => <section>Mods for this game</section> };
    render(<GameDetails mods={mods} entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(tabLabels()).toEqual(['Overview', 'Fixes1', 'Mods3', 'Benchmark', 'Guides']);
    expect(screen.getByText('Mods for this game')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Mods/ }));
    expect(screen.getByText('Mods panel')).toBeInTheDocument();
  });

  describe('mods seam takes over mod recipes', () => {
    const seam = (over: Record<string, unknown> = {}) => ({
      count: 1,
      renderTab: ({ modRecipes }: { modRecipes: RecipeEntry[] }) => <ul>{modRecipes.map((r) => <li key={r.id}>mod-panel:{r.title}</li>)}</ul>,
      ...over,
    });
    const mixed = () => game([
      recipe({ id: 'a', category: 'fix', title: 'A fix' }),
      recipe({ id: 'm', category: 'mod', title: 'A legacy mod' }),
    ]);

    it('hides mod recipes from Fixes and from its count, and hands them to the Mods tab', () => {
      render(<GameDetails tab="fixes" mods={seam()} entry={mixed()} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('A fix')).toBeInTheDocument();
      expect(screen.queryByText('A legacy mod')).toBeNull();
      expect(screen.getByTestId('game-tab-count-fixes')).toHaveTextContent('1');
      fireEvent.click(screen.getByRole('button', { name: /^Mods/ }));
      expect(screen.getByText('mod-panel:A legacy mod')).toBeInTheDocument();
    });

    it('passes the open handler, context and applied status to the Mods tab', async () => {
      const onOpenRecipe = vi.fn();
      const renderTab = vi.fn(() => <p>panel</p>);
      render(<GameDetails tab="mods" mods={seam({ renderTab })} entry={mixed()} onOpenRecipe={onOpenRecipe} onBack={vi.fn()} />);
      await waitFor(() => expect(Object.keys((renderTab.mock.calls.at(-1) as any)[0].status)).toContain('m'));
      const arg = (renderTab.mock.calls.at(-1) as any)[0];
      expect(arg.onOpenRecipe).toBe(onOpenRecipe);
      expect(arg.recipeCtx).toEqual({ installDir: '/games/Dead Space 2', gameKey: 'steam:47780' });
      expect(arg.modRecipes.map((r: RecipeEntry) => r.id)).toEqual(['m']);
    });

    it('shows no Fixes tab when the only recipe is a mod', () => {
      render(<GameDetails mods={seam()} entry={game([recipe({ id: 'm', category: 'mod', title: 'A legacy mod' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(tabLabels()).toEqual(['Overview', 'Mods1', 'Benchmark', 'Guides']);
    });

    it('excludeRecipeIds hides a managed mod legacy recipe everywhere', () => {
      render(<GameDetails tab="mods" mods={seam({ excludeRecipeIds: ['m'] })} entry={mixed()} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.queryByText('mod-panel:A legacy mod')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /^Fixes/ }));
      expect(screen.queryByText('A legacy mod')).toBeNull();
    });

    it('without a seam, mod recipes stay in Fixes and are counted', () => {
      render(<GameDetails tab="fixes" entry={mixed()} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
      expect(screen.getByText('A legacy mod')).toBeInTheDocument();
      expect(screen.getByTestId('game-tab-count-fixes')).toHaveTextContent('2');
    });
  });

  it('Overview points at saved changes that can be restored, and the button opens Fixes', async () => {
    window.loadkit.listRecipeRecovery = vi.fn(async () => [{ recipeId: 'old-fix', appliedAt: '2026-10-08', recoveryNeeded: false }]);
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(await screen.findByText(/saved changes you can restore/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See saved changes' }));
    expect(screen.getByRole('button', { name: /^Fixes/ })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('button', { name: 'Restore saved changes' })).toBeInTheDocument();
  });

  it('Overview shows no saved-changes note when there is nothing to restore', async () => {
    window.loadkit.listRecipeRecovery = vi.fn(async () => []);
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(window.loadkit.listRecipeRecovery).toHaveBeenCalled());
    expect(screen.queryByText(/saved changes you can restore/i)).toBeNull();
  });

  it('the Overview fix summary says how many fixes are applied and "See Fixes" switches tabs', async () => {
    (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: true, installState: 'installed', removedSinceApplied: false, updatedUpstream: false }));
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    expect(await screen.findByText(/1 fix applied/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See Fixes' }));
    expect(screen.getByRole('button', { name: /^Fixes/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Recipe a')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::tab::fixes'));
  });

  it('L1/R1 move between the game tabs, wrapping around, and hand the bumpers back on leaving', () => {
    const { unmount } = render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    const current = () => document.querySelector('[aria-current="page"]')?.textContent;
    act(() => dispatchTab(1));
    expect(current()).toBe('Fixes1');
    act(() => dispatchTab(-1)); act(() => dispatchTab(-1));
    expect(current()).toBe('Guides');
    act(() => dispatchTab(1));
    expect(current()).toBe('Overview');
    const top = vi.fn();
    pushTabHandler(top, { base: true });
    unmount();
    dispatchTab(1);
    expect(top).toHaveBeenCalledWith(1);
  });

  it('the D-pad goes from the hero to the tab row and down into the tab content', async () => {
    // jsdom has no layout, so give each control a place: hero actions above the tab row, the
    // first fix row below it. Norigin then resolves Down by geometry, as it does on a device.
    const rows: Record<string, [number, number]> = { Back: [0, 0], Play: [0, 100], Overview: [0, 200], Fixes1: [150, 200],
      Benchmark: [300, 200], Guides: [450, 200], Settings: [600, 200] };
    const at = (el: HTMLElement) => {
      const text = el.textContent ?? '';
      return rows[text] ?? (text.startsWith('Recipe a') ? [0, 300] : [800, 100]);
    };
    const props = { offsetLeft: (el: HTMLElement) => at(el)[0], offsetTop: (el: HTMLElement) => at(el)[1],
      offsetWidth: () => 100, offsetHeight: () => 40 };
    const saved = Object.entries(props).map(([name, get]) => {
      const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return get(this as HTMLElement); } });
      return [name, before] as const;
    });
    const spy = { mockRestore: () => saved.forEach(([name, before]) => {
      if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as any)[name];
    }) };
    try {
      render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
      setFocus('game-details::play');
      await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::play'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::tab::overview'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::tab::fixes'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::recipe::a'));
      expect(nodelessFocusableKeys()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it('swaps the panel when another tab is chosen, and swaps back', () => {
    render(<GameDetails tab="fixes" entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Benchmark' }));
    expect(screen.queryByText('Recipe a')).toBeNull();
    expect(screen.getByRole('button', { name: 'Benchmark' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: /^Fixes/ }));
    expect(screen.getByText('Recipe a')).toBeInTheDocument();
  });

  // The header is the page's identity, not a panel — it must survive a tab change, the way
  // Steam keeps the hero and Play button above its own tabs.
  it('keeps the game header and Play button across tab changes', () => {
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Benchmark' }));
    expect(screen.getByText('Dead Space 2')).toBeInTheDocument();
    expect(screen.getByText('Play')).toBeInTheDocument();
  });

  // The defect class this screen has produced twice. A tab that is not rendered must not leave
  // a focusable behind, or the D-pad dies on exactly the screen the operator tests.
  it('leaves no node-less focusable behind after switching tabs', () => {
    render(<GameDetails entry={game([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Benchmark' }));
    fireEvent.click(screen.getByRole('button', { name: /^Fixes/ }));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('tabs read Overview, Fixes with its count, Benchmark, Guides, Settings (Epic/GOG launch settings live in Settings)', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' }), recipe({ id: 'b' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    await screen.findByRole('button', { name: /running with/i });
    expect(tabLabels()).toEqual(['Overview', 'Fixes2', 'Benchmark', 'Guides', 'Settings']);
  });

  it('a game with no fixes has no Fixes tab', async () => {
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    expect(tabLabels()).toEqual(['Overview', 'Benchmark', 'Guides']);
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('launch settings live under Settings, not under Fixes', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: 'Proton build' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Proton build' })).toBeInTheDocument();
  });

  it('"Running with" names the build and opens the Launch tab; no "0 fixes"', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    const btn = await screen.findByRole('button', { name: /running with/i });
    expect(btn.textContent).toContain('GE-Proton10-4');
    expect(btn.textContent).not.toMatch(/0 fix/);
    fireEvent.click(btn);
    expect(await screen.findByRole('heading', { name: 'Proton build' })).toBeInTheDocument();
  });

  // Spec §4: selecting it switches to Launch AND focuses the first control, so a controller
  // player lands on the Proton build picker rather than on the tab strip.
  it('"Running with" focuses the chosen Proton build once the Launch panel has loaded', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /running with/i }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('launch-settings::runner::ge'));
  });

  it('"Running with" leaves focus alone if the player moved on before the panel loaded', async () => {
    const waiting: ((v: unknown) => void)[] = [];
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    const btn = await screen.findByRole('button', { name: /running with/i });
    const loaded = await (window as any).loadkit.launchProfile.view();
    (window as any).loadkit.launchProfile.view = vi.fn(() => new Promise((r) => { waiting.push(r); }));
    fireEvent.click(btn);
    await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::tab::settings'));
    setFocus('game-details::back');
    await act(async () => { waiting.forEach((r) => r(loaded)); });
    await screen.findByRole('heading', { name: 'Proton build' });
    expect(getCurrentFocusKey()).toBe('game-details::back');
  });

  it('after "Running with" has focused the panel once, picking the Launch tab later leaves focus on the tab', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /running with/i }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('launch-settings::runner::ge'));
    fireEvent.click(screen.getByRole('button', { name: /^Fixes/ }));
    setFocus('game-details::tab::settings');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Proton build' });
    expect(getCurrentFocusKey()).toBe('game-details::tab::settings');
  });

  it('picking the Launch tab itself leaves focus on the tab', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    await screen.findByRole('button', { name: /running with/i });
    setFocus('game-details::tab::settings');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Proton build' });
    expect(getCurrentFocusKey()).toBe('game-details::tab::settings');
  });

  it('"Running with" follows a build picked in Launch once the player leaves that tab', async () => {
    render(<GameDetails entry={epicGame([recipe({ id: 'a' })])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);
    expect((await screen.findByRole('button', { name: /running with/i })).textContent).toContain('GE-Proton10-4');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Proton build' });
    (window as any).loadkit.launchProfile.view = vi.fn(async () => ({ installationId: 'i', effective: {}, userLayer: null, toggles: [], editable: true,
      runners: [{ id: 'p9', label: 'Proton 9', capabilities: [], interim: false, current: true, downgrade: false }] }));
    fireEvent.click(screen.getByRole('button', { name: /^Fixes/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /running with/i }).textContent).toContain('Proton 9'));
  });

  it('the Apple Silicon card shows only on macOS', () => {
    const storeFor = (os: 'macos' | 'linux') => {
      const store = createStore();
      store.set(platformAtom, { os, nodePlatform: os === 'macos' ? 'darwin' : 'linux', isSteamDeck: false, isGameMode: false,
        deviceClass: 'generic-desktop', screen: { width: 1440, height: 900 } } as any);
      return store;
    };
    const region = () => screen.queryByRole('region', { name: 'Loadkit Apple Silicon compatibility' });
    const { unmount } = render(<Provider store={storeFor('linux')}><GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} /></Provider>);
    expect(region()).toBeNull();
    unmount();
    render(<Provider store={storeFor('macos')}><GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} /></Provider>);
    expect(region()).not.toBeNull();
  });
});


describe('Owned game details', () => {
  const owned = () => ({ ...game([recipe({ id: 'a' })]), installed: null, owned: { appId: '47780', name: 'Dead Space 2' } });
  it('shows read-only fixes and guides, installs through Steam and never reads apply status', async () => {
    const install = vi.fn(async () => ({ ok: false, reason: 'Steam is not installed.' }));
    (window as any).loadkit.steam = { install };
    const onOpenRecipe = vi.fn();
    const onLaunch = vi.fn();
    render(<GameDetails entry={owned()} onOpenRecipe={onOpenRecipe} onBack={vi.fn()} onLaunch={onLaunch} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Install in Steam' })).toHaveClass('is-focused'));
    expect(screen.getByText('Recipe a')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Recipe a/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Benchmark' })).not.toBeInTheDocument();
    expect(window.loadkit.recipeApplyStatus).not.toHaveBeenCalled();
    expect(nodelessFocusableKeys()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Install in Steam' }));
    expect(await screen.findByText('Steam is not installed.')).toBeInTheDocument();
    expect(install).toHaveBeenCalledWith('47780');
    expect(onOpenRecipe).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it('opens a guide and returns with a real selector before the game is installed', async () => {
    (window as any).loadkit.getGuides = vi.fn(async () => ({ source: 'live', guides: [{
      slug: 'ds2-setup', title: 'Owned game guide', summary: 'Setup', body: 'Read before installing', gameId: '7', gameSlug: 'ds2',
    }] }));
    render(<GameDetails entry={owned()} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Guides' }));
    fireEvent.click(await screen.findByText('Owned game guide'));
    expect(screen.getByText('Read before installing')).toBeInTheDocument();
    expect(nodelessFocusableKeys()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dead Space 2' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guides' })).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
    expect(window.loadkit.recipeApplyStatus).not.toHaveBeenCalled();
  });
});


it('an uninstalled game\'s Fixes tab shows its count like the installed variant', () => {
  const entry = { ...game([recipe({ id: 'a' }), recipe({ id: 'b' })]), installed: null, owned: { appId: '47780', name: 'Dead Space 2' } };
  render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(screen.getByRole('button', { name: /^Fixes/ })).toHaveTextContent('Fixes2');
});

it('labels a saved owned game with the last refresh and failed check state', () => {
  render(<GameDetails entry={{ ...game([]), installed: null, owned: { appId: '620', name: 'Portal 2', source: 'live', status: 'unavailable', lastSyncedAt: '2026-09-10T10:00:00Z' } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(screen.getByText(/Showing saved ownership/)).toHaveTextContent('Last successful refresh:');
  expect(screen.getByText(/Showing saved ownership/)).toHaveTextContent('Steam library is currently unavailable.');
  expect(screen.getByText(/Showing saved ownership/)).toHaveTextContent(new Date('2026-09-10T10:00:00Z').toLocaleString());
  expect(window.loadkit.recipeApplyStatus).not.toHaveBeenCalled();
});

it('keeps owned GOG details and guides available without offering Steam installation', async () => {
  const install = vi.fn();
  Object.assign(window.loadkit.steam ?? (window.loadkit.steam = {} as typeof window.loadkit.steam), { install });
  render(<GameDetails entry={{ ...game([]), installed: null, owned: { store: 'gog', appId: '123', name: 'GOG Fixture', source: 'cache', status: 'expired' } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Install in Steam' })).not.toBeInTheDocument();
  expect(screen.getByText(/GOG · Saved ownership/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Guides' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toHaveClass('is-focused'));
  expect(install).not.toHaveBeenCalled();
});

it('does not offer the native Mac installer on another operating system', () => {
  render(<GameDetails entry={{ ...game([]), installed: null,
    owned: { store: 'gog', appId: '123', name: 'GOG Fixture' },
    storeMetadata: { platforms: ['macos'] } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Install with Loadkit' })).not.toBeInTheDocument();
  expect(screen.getByText(/no Windows build listed/i)).toBeInTheDocument();
});

it('offers the managed Proton installer for a Windows GOG build on Linux', async () => {
  render(<GameDetails entry={{ ...game([]), installed: null,
    owned: { store: 'gog', appId: '123', name: 'GOG Windows Fixture' },
    storeMetadata: { platforms: ['windows'] } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Install with Loadkit' })).toHaveClass('is-focused'));
  expect(screen.getByText(/Native versions: Windows/i)).toBeInTheDocument();
});

it('installs a native Mac GOG game in Loadkit, reports progress, and becomes Play', async () => {
  let changed: ((job: any) => void) | undefined;
  const ready = { id: crypto.randomUUID(), store: 'gog' as const, gameId: '123', name: 'GOG Fixture', state: 'ready' as const,
    installDir: '/Users/player/Games/Loadkit/Fixture.app', progress: { writtenBytes: 10, totalBytes: 10, percent: 100 } };
  let finishStart!: (job: typeof ready) => void;
  const active = { ...ready, state: 'downloading' as const, progress: { writtenBytes: 5, totalBytes: 10, percent: 50 } };
  window.loadkit.gameInstall = {
    get: vi.fn(async () => null),
    start: vi.fn(() => new Promise<typeof ready>(resolve => { finishStart = resolve; })), retry: vi.fn(async () => ready), cancel: vi.fn(async () => {}),
    onChanged: vi.fn((cb) => { changed = cb; return () => {}; }),
  };
  const onLaunch = vi.fn();
  const entry = { ...game([]), installed: null, owned: { store: 'gog' as const, appId: '123', name: 'GOG Fixture' },
    storeMetadata: { platforms: ['macos' as const] } };
  const store = createStore();
  store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1440, height: 900 } });
  render(<Provider store={store}><GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} /></Provider>);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Install with Loadkit' })).toHaveClass('is-focused'));
  fireEvent.click(screen.getByRole('button', { name: 'Install with Loadkit' }));
  expect(window.loadkit.gameInstall.start).toHaveBeenCalledWith('123');
  act(() => changed!(active));
  expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  expect(screen.getByRole('button', { name: 'Cancel installation' })).toBeInTheDocument();
  expect(nodelessFocusableKeys()).toEqual([]);
  await act(async () => { changed!(ready); finishStart(ready); });
  fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
  expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({
    installed: { appId: '123', name: 'GOG Fixture', installDir: ready.installDir, store: 'gog' },
  }));
});

it('shows owned Epic games without offering a Steam install', () => {
  render(<GameDetails entry={{ ...game([]), installed: null, owned: { store: 'epic', appId: 'EpicGame', name: 'Epic Fixture', source: 'cloud' } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(screen.getByText(/Epic · Saved ownership/)).toBeInTheDocument();
  expect(screen.getByText(/Install this game with Heroic/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Install in Steam' })).not.toBeInTheDocument();
});

it('shows recovery history with no Play or retry action', async () => {
  const recovery = { id: '', store: 'gog' as const, gameId: '123', name: 'GOG Fixture', state: 'recovery-needed' as const,
    installDir: '', progress: null, message: 'Restore the original runner before using this game.' };
  window.loadkit.gameInstall = { get: vi.fn(async () => recovery), start: vi.fn(), retry: vi.fn(), cancel: vi.fn(), onChanged: vi.fn(() => () => {}) };
  const onLaunch = vi.fn();
  render(<GameDetails entry={{ ...game([]), installed: null, owned: { store: 'gog', appId: '123', name: 'GOG Fixture' },
    storeMetadata: { platforms: ['windows'] } }} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} />);
  expect(await screen.findByText(recovery.message)).toBeInTheDocument();
  const button = screen.getByRole('button', { name: 'Recovery required' });
  expect(button).toHaveAttribute('aria-disabled', 'true'); fireEvent.click(button);
  expect(onLaunch).not.toHaveBeenCalled(); expect(window.loadkit.gameInstall.retry).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
});

it('shows read-only signed guidance with full instructions, plain sources and no apply callback', async () => {
  const entry = game([]);
  entry.game!.readOnlyCatalog = { ...signedStatus(), mode: 'read-only', source: 'signed-cache', gameId: 'uuid', version: 3,
    issuedAt: Date.now(), expiresAt: Date.now() + 3600000, policyFresh: true, refreshing: false, lastCheckedAt: null, nextRefreshAt: null, error: null,
    recipes: [readonlyRecipe({ id: 'read-only', title: 'Read-only guide', introText: 'Review this first', prerequisitesText: 'Own this copy', caveatsText: 'No guarantee',
      steps: [{ kind: 'manual', manualText: 'Open the in-game menu' }], provenance: [{ url: 'https://example.test/evidence', supports: 'Tested' }] })] };
  const open = vi.fn();
  window.loadkit.getGameLibrary = vi.fn(async () => [entry]);
  render(<GameDetails tab="fixes" entry={entry} onOpenRecipe={open} onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Read-only guide · fix' }));
  expect(screen.getByText('Open the in-game menu')).toBeTruthy();
  expect(screen.getByText('Own this copy')).toBeTruthy();
  expect(screen.getByText(/Loadkit cannot apply/)).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull(); expect(open).not.toHaveBeenCalled();
  expect(screen.queryByText(/Automatic fixes:/)).toBeNull();
  expect(nodelessFocusableKeys()).toEqual([]);
});

it('keeps journal recovery reachable when the signed catalog has no matching game', async () => {
  const entry = game([]); entry.game = null; entry.catalogStatus = signedStatus({source:'unavailable',snapshotVerified:false,error:'Catalog unavailable'});
  window.loadkit.getGameLibrary = vi.fn(async () => [entry]);
  window.loadkit.listRecipeRecovery = vi.fn(async () => [{ recipeId: 'old-fix', appliedAt: '2026-10-08', recoveryNeeded: false }]);
  window.loadkit.revertRecipe = vi.fn(async () => ({ ok: true }));
  render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Restore saved changes' }));
  expect(window.loadkit.revertRecipe).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
  await waitFor(() => expect(window.loadkit.revertRecipe).toHaveBeenCalledWith('old-fix', 'steam:47780'));
});

it('updates an open game details page after background revocation instead of retaining its old guidance', async () => {
  const entry = game([]);
  entry.game!.readOnlyCatalog = { ...signedStatus(), mode: 'read-only', source: 'signed-cache', gameId: 'uuid', version: 1, issuedAt: 0, expiresAt: 1, policyFresh: false, refreshing: false, lastCheckedAt: null, nextRefreshAt: null, error: null, recipes: [readonlyRecipe({ id: 'withdrawn', title: 'Withdrawn guide' })] };
  let notify = () => {};
  window.loadkit.onGameCatalogChanged = listener => { notify = listener; return () => {}; };
  window.loadkit.getGameLibrary = vi.fn().mockResolvedValueOnce([entry]).mockResolvedValue([{ ...entry, game: null, catalogStatus: signedStatus() }]);
  render(<GameDetails tab="fixes" entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  expect(await screen.findByText('Withdrawn guide · fix')).toBeTruthy();
  await act(async () => { notify(); });
  expect(screen.queryByText('Withdrawn guide · fix')).toBeNull();
});

it('shows a pushed test game under its new track while its page is open', async () => {
  const entry = game([]);
  entry.installed = { ...entry.installed!, store: 'manual', appId: 'pushed:mine', name: 'Mine (dev)' };
  let notify = () => {};
  window.loadkit.onLibraryChanged = listener => { notify = listener; return () => {}; };
  window.loadkit.getGameLibrary = vi.fn(async () => [{ ...entry, installed: { ...entry.installed!, name: 'Mine (beta)' } }]);
  render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
  await act(async () => { notify(); });
  expect((await screen.findAllByText(/Mine \(beta\)/)).length).toBeGreaterThan(0);
});

it('withholds stale signed props on initial open after a missed withdrawal event',async()=>{
 const entry=game([]);entry.game!.readOnlyCatalog={...signedStatus(),gameId:'uuid',recipes:[readonlyRecipe({id:'old',title:'Missed withdrawal'})]};
 let done!:(rows:LibraryGame[])=>void;window.loadkit.getGameLibrary=vi.fn(()=>new Promise<LibraryGame[]>(resolve=>{done=resolve;}));
 render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()}/>);
 expect(screen.queryByText('Missed withdrawal · fix')).toBeNull();expect(screen.getByText('Dead Space 2')).toBeTruthy();
 expect(screen.getByText('Checking catalog guidance…')).toBeTruthy();await act(async()=>{});
 await act(async()=>done([{...entry,game:null,catalogStatus:signedStatus()}]));expect(screen.queryByText('Missed withdrawal · fix')).toBeNull();
 expect(window.loadkit.getGameLibrary).toHaveBeenCalledTimes(1);expect(screen.queryByText(/guidance is unavailable/)).toBeNull();
});
it.each(['installed','owned'] as const)('shows successful unavailable IPC for an unmatched %s game',async kind=>{
 const entry=game([]);entry.game=null;entry.catalogStatus=signedStatus({source:'unavailable',snapshotVerified:false,version:null,error:'Catalog unavailable',errorCode:'snapshot'});
 const row=kind==='owned'?{...entry,installed:null,owned:{appId:'47780',name:'Dead Space 2',store:'steam' as const}}:entry;
 window.loadkit.getGameLibrary=vi.fn(async()=>[row]);render(<GameDetails entry={row} onOpenRecipe={vi.fn()} onBack={vi.fn()}/>);
 expect(await screen.findByText('Catalog unavailable')).toBeTruthy();expect(screen.queryByText(/No curated content/)).toBeNull();expect(screen.queryByText(/Loadkit has no fixes/)).toBeNull();
});
it.each(['installed','owned'] as const)('does not claim an empty catalog for a %s game while the signed catalog is still the bundled seed',async kind=>{
 const entry=game([]);entry.catalogStatus=signedStatus({source:'bundled-seed',snapshotVerified:false,version:null});
 if(kind==='owned')entry.game=null;
 const row=kind==='owned'?{...entry,installed:null,owned:{appId:'47780',name:'Dead Space 2',store:'steam' as const}}:entry;
 window.loadkit.getGameLibrary=vi.fn(async()=>[row]);render(<GameDetails entry={row} onOpenRecipe={vi.fn()} onBack={vi.fn()}/>);
 await act(async()=>{await Promise.resolve();});
 expect(screen.queryByText(/No curated content/)).toBeNull();expect(screen.queryByText(/Loadkit has no fixes/)).toBeNull();
});
it('latest rejection clears guidance and older success cannot resurrect it',async()=>{
 const entry=game([]);entry.game!.readOnlyCatalog={...signedStatus(),gameId:'uuid',recipes:[readonlyRecipe({id:'old',title:'Old instructions'})]};
 let done!:(rows:LibraryGame[])=>void;let notify!:()=>void;window.loadkit.getGameLibrary=vi.fn().mockImplementationOnce(()=>new Promise(r=>{done=r;})).mockRejectedValue(Error('failed'));
 window.loadkit.onGameCatalogChanged=listener=>{notify=listener;return()=>{};};render(<GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()}/>);
 await act(async()=>{});await act(async()=>notify());expect(screen.getAllByText(/guidance is unavailable/).length).toBeGreaterThan(0);
 await act(async()=>done([entry]));expect(screen.queryByText('Old instructions · fix')).toBeNull();
});
it('navigation and unmount invalidate the earlier initial catalog read',async()=>{
 const old=game([]);old.catalogStatus=signedStatus();const next={...game([]),installed:{...old.installed,appId:'next',name:'Next game'},catalogStatus:signedStatus({version:2})};
 let done!:(rows:LibraryGame[])=>void;window.loadkit.getGameLibrary=vi.fn().mockImplementationOnce(()=>new Promise(r=>{done=r;})).mockResolvedValue([next]);
 const props={onOpenRecipe:vi.fn(),onBack:vi.fn()};const view=render(<GameDetails {...props} entry={old}/>);await act(async()=>{});
 view.rerender(<GameDetails {...props} entry={next}/>);await act(async()=>{});await act(async()=>done([old]));
 expect(screen.getByText('Next game')).toBeTruthy();expect(screen.queryByText('Dead Space 2')).toBeNull();view.unmount();
});

describe('Epic managed install controls', () => {
  const epicJob = (over: Record<string, unknown> = {}) => ({ id: 'job-1', store: 'epic' as const, gameId: 'Sugar', name: 'Epic Fixture',
    state: 'ready' as const, installDir: '/games/epic/Fixture', progress: null, ...over });
  const linux = () => {
    const store = createStore();
    store.set(platformAtom, { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
      deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } });
    return store;
  };
  const mockApi = (job: unknown, extra: Record<string, unknown> = {}) => {
    const api = { get: vi.fn(async () => job), start: vi.fn(async () => epicJob({ state: 'downloading' })), adopt: vi.fn(async () => epicJob({ state: 'adopting' })),
      retry: vi.fn(async () => epicJob()), cancel: vi.fn(async () => {}), update: vi.fn(async () => epicJob()), repair: vi.fn(async () => epicJob()),
      resolveCloud: vi.fn(async () => epicJob()), adoptable: vi.fn(async () => []), onChanged: vi.fn(() => () => {}), ...extra };
    (window as any).loadkit.epicInstall = api;
    return api;
  };
  const owned = () => ({ ...game([]), installed: null, owned: { store: 'epic' as const, appId: 'Sugar', name: 'Epic Fixture' } });
  const heroic = (): LibraryGame => ({ ...game([]), installed: { appId: 'Sugar', name: 'Epic Fixture', installDir: '/heroic/Fixture', store: 'epic' } });
  const view = (entry: any, store = linux(), onLaunch = vi.fn()) => {
    render(<Provider store={store}><GameDetails entry={entry} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch} /></Provider>);
    return onLaunch;
  };

  it('offers Manage with Loadkit for a Heroic-installed Epic game on Linux', async () => {
    const api = mockApi(null);
    view(heroic());
    fireEvent.click(await screen.findByRole('button', { name: 'Manage with Loadkit' }));
    expect(api.adopt).toHaveBeenCalledWith('Sugar');
    expect(screen.getByText("Loadkit will check the game files and copy your saves. Heroic's copy is left as it is.")).toBeInTheDocument();
  });

  it('offers Install with Loadkit for an owned, uninstalled Epic game and focuses it', async () => {
    const api = mockApi(null);
    view(owned());
    const button = await screen.findByRole('button', { name: 'Install with Loadkit' });
    await waitFor(() => expect(button).toHaveClass('is-focused'));
    fireEvent.click(button);
    expect(api.start).toHaveBeenCalledWith('Sugar');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('shows the adopting and verifying copy', async () => {
    mockApi(epicJob({ state: 'adopting' }));
    view(owned());
    expect(await screen.findByRole('button', { name: 'Taking over…' })).toBeInTheDocument();
    expect(screen.getByText('Registering the Heroic installation.')).toBeInTheDocument();
  });

  it('asks which save to keep when the cloud is newer', async () => {
    const api = mockApi(epicJob({ cloud: 'remote-newer', origin: 'adopted' }), { resolveCloud: vi.fn(async () => epicJob({ cloud: 'remote-newer', origin: 'adopted' })) });
    view(owned());
    expect(await screen.findByText('Your Epic cloud save is newer than the save copied from Heroic. Choose which one to keep.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my Heroic save' }));
    expect(api.resolveCloud).toHaveBeenCalledWith('job-1', 'keep-local');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Use cloud save' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(screen.getByRole('button', { name: 'Use cloud save' }));
    expect(api.resolveCloud).toHaveBeenCalledWith('job-1', 'use-cloud');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('a downloaded game\'s cloud choice keeps this device\'s save, not Heroic\'s', async () => {
    const api = mockApi(epicJob({ cloud: 'remote-newer', origin: 'download' }));
    view(owned());
    expect(await screen.findByText('Your Epic cloud save is newer than the save on this device. Choose which one to keep.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Keep my Heroic save' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: "Keep this device's save" }));
    expect(api.resolveCloud).toHaveBeenCalledWith('job-1', 'keep-local');
  });

  it('shows Repair for recovery-needed', async () => {
    const api = mockApi(epicJob({ state: 'recovery-needed', message: 'Game files changed.' }));
    view(owned());
    expect(await screen.findByText('Game files changed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Repair' }));
    expect(api.repair).toHaveBeenCalledWith('job-1');
  });

  it('a failed Epic job offers Repair next to Retry and calls repair(jobId)', async () => {
    const api = mockApi(epicJob({ state: 'failed', message: 'Some game files are damaged or missing. Use Repair to fix them.' }));
    view(owned());
    expect(await screen.findByRole('button', { name: 'Retry installation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Repair' }));
    expect(api.repair).toHaveBeenCalledWith('job-1');
    expect(api.retry).not.toHaveBeenCalled();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('an interrupted Epic job offers Repair too', async () => {
    mockApi(epicJob({ state: 'interrupted' }));
    view(owned());
    expect(await screen.findByRole('button', { name: 'Repair' })).toBeInTheDocument();
  });

  it('shows Play for a ready managed Epic game and launches with store epic', async () => {
    mockApi(epicJob({ origin: 'adopted' }));
    const onLaunch = view(owned());
    expect(await screen.findByText('Installed and ready to play.')).toBeInTheDocument();
    expect(screen.getByText("Also in Heroic — update this game from Loadkit only. Don't uninstall it from Heroic — that deletes the game files Loadkit uses.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({
      installed: { appId: 'Sugar', name: 'Epic Fixture', installDir: '/games/epic/Fixture', store: 'epic' },
    }));
  });

  it('a busy Epic launch from the controls says Epic is busy', async () => {
    mockApi(epicJob());
    const onLaunch = vi.fn(async () => ({ ok: false, reason: 'busy' }));
    view(heroic(), linux(), onLaunch);
    expect(await screen.findByText('Installed and ready to play.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Play' }).pop()!);
    expect(await screen.findByText('Epic is busy installing another game. Try again when it finishes.')).toBeInTheDocument();
  });

  it('offers an Update button when a newer version exists', async () => {
    const api = mockApi(epicJob({ updateAvailable: '1.2.3' }));
    view(owned());
    fireEvent.click(await screen.findByRole('button', { name: 'Update to 1.2.3' }));
    expect(api.update).toHaveBeenCalledWith('job-1');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('on the installed screen, a held Heroic twin shows both save buttons and no Play', async () => {
    const api = mockApi(epicJob({ cloud: 'remote-newer', origin: 'adopted' }));
    view(heroic());
    fireEvent.click(await screen.findByRole('button', { name: 'Keep my Heroic save' }));
    expect(api.resolveCloud).toHaveBeenCalledWith('job-1', 'keep-local');
    expect(screen.getByRole('button', { name: 'Use cloud save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
    expect(screen.getByText('Choose which save to keep below.')).toBeInTheDocument();
  });

  it('moves controller focus to Use cloud save when the cloud choice replaces Play', async () => {
    let push: ((job: any) => void) | undefined;
    mockApi(epicJob({ origin: 'adopted' }), { onChanged: vi.fn((cb) => { push = cb; return () => {}; }) });
    const entry = heroic(); entry.installed.managed = true;
    view(entry);
    await screen.findByText('Installed and ready to play.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).toHaveClass('is-focused'));
    act(() => push!(epicJob({ origin: 'adopted', cloud: 'remote-newer' })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Use cloud save' })).toHaveClass('is-focused'));
    expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
  });

  it('on the installed screen, a ready Heroic twin offers Play from the controls', async () => {
    mockApi(epicJob());
    const onLaunch = view(heroic());
    expect(await screen.findByText('Installed and ready to play.')).toBeInTheDocument();
    expect(screen.queryByText('Choose which save to keep below.')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Play' }).pop()!);
    expect(onLaunch).toHaveBeenCalled();
  });

  it('on the installed screen, a managed copy keeps its own Play and shows only the update', async () => {
    mockApi(epicJob({ updateAvailable: '2.0' }));
    const entry = heroic(); entry.installed.managed = true;
    view(entry);
    expect(await screen.findByRole('button', { name: 'Update to 2.0' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Play' })).toHaveLength(1);
  });

  it('applies a pushed update and is not overwritten by a late initial read', async () => {
    let push: ((job: any) => void) | undefined; let resolveGet!: (job: any) => void;
    mockApi(null, { get: vi.fn(() => new Promise(r => { resolveGet = r; })), onChanged: vi.fn((cb) => { push = cb; return () => {}; }) });
    view(owned());
    act(() => push!(epicJob({ updateAvailable: '3.0' })));
    await act(async () => { resolveGet(null); });
    expect(await screen.findByRole('button', { name: 'Update to 3.0' })).toBeInTheDocument();
  });

  it('unsubscribes from job updates on unmount', async () => {
    const unsubscribe = vi.fn();
    mockApi(null, { onChanged: vi.fn(() => unsubscribe) });
    const { unmount } = render(<Provider store={linux()}><GameDetails entry={owned()} onOpenRecipe={vi.fn()} onBack={vi.fn()} /></Provider>);
    await screen.findByRole('button', { name: 'Install with Loadkit' });
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('does not show Epic install controls on macOS', () => {
    const api = mockApi(null);
    const store = createStore();
    store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin', isSteamDeck: false, isGameMode: false,
      deviceClass: 'generic-desktop', screen: { width: 1440, height: 900 } });
    view(owned(), store);
    expect(screen.queryByRole('button', { name: 'Install with Loadkit' })).not.toBeInTheDocument();
    expect(screen.getByText(/Install this game with Heroic/)).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('keeps the GOG controls rendering the same status table and progress bar', async () => {
    const job = { id: 'g1', store: 'gog' as const, gameId: '123', name: 'GOG Fixture', state: 'downloading' as const,
      installDir: '/g', progress: { writtenBytes: 5, totalBytes: 10, percent: 50 } };
    window.loadkit.gameInstall = { get: vi.fn(async () => job), start: vi.fn(), retry: vi.fn(), cancel: vi.fn(), onChanged: vi.fn(() => () => {}) };
    view({ ...game([]), installed: null, owned: { store: 'gog', appId: '123', name: 'GOG Fixture' }, storeMetadata: { platforms: ['windows'] } });
    expect(await screen.findByText('Downloaded 50%.')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Installing GOG Fixture' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByRole('button', { name: 'Installing 50%' })).toBeInTheDocument();
  });
});

describe('GameDetails launch settings', () => {
  const managedView = { installationId: 'i', effective: { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] }, userLayer: null, runners: [], toggles: [], editable: true };
  const openLaunch = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Settings' })); };
  it('shows Launch settings for a managed GOG install, not for a Steam game', async () => {
    const view = vi.fn(async () => managedView);
    (window as any).loadkit.launchProfile = { view, setUser: vi.fn() };
    const { unmount } = render(<GameDetails entry={{ ...game([]), installed: { appId: '123', name: 'G', installDir: '/g', store: 'gog' } as any }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await openLaunch();
    expect(await screen.findByText('Applies the next time you play.')).toBeTruthy();
    expect(view).toHaveBeenCalledWith('gog', '123', '/g');
    unmount();
    view.mockClear();
    render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Back')).toBeTruthy());
    expect(view).not.toHaveBeenCalled();
    expect(screen.queryByText('Applies the next time you play.')).toBeNull();
  });

  it('shows Launch settings for a managed Epic install', async () => {
    const view = vi.fn(async () => managedView);
    (window as any).loadkit.launchProfile = { view, setUser: vi.fn() };
    render(<GameDetails entry={{ ...game([]), installed: { appId: 'Sugar', name: 'E', installDir: '/e', store: 'epic', managed: true } as any }} onOpenRecipe={vi.fn()} onBack={vi.fn()} />);
    await openLaunch();
    expect(await screen.findByText('Applies the next time you play.')).toBeTruthy();
    expect(view).toHaveBeenCalledWith('epic', 'Sugar', '/e');
  });

  it('tells the player a Proton build switch is coming (with the first-time download size) while Play prepares, then shows the outcome', async () => {
    const pendingView = { ...managedView, pendingRunner: 'new', runners: [
      { id: 'old', label: 'UMU 10', capabilities: [], interim: false, current: true, downgrade: false },
      { id: 'new', label: 'GE 11', capabilities: [], interim: true, current: false, downgrade: false, downloadBytes: 450_000_000 }] };
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => pendingView), setUser: vi.fn() };
    let finish: (v: unknown) => void = () => {};
    const onLaunch = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    render(<GameDetails entry={{ ...game([]), installed: { appId: '123', name: 'G', installDir: '/g', store: 'gog' } as any }} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={onLaunch as any} />);
    await openLaunch();
    await screen.findByText('Applies the next time you play.');
    fireEvent.click(screen.getByText('Play'));
    expect(await screen.findByText('Switching to GE 11 — the first time downloads about 450 MB.')).toBeInTheDocument();
    finish({ ok: false, reason: 'open-failed', notice: "Couldn't prepare GE 11. Check your connection and try again, or pick another Proton build in Launch settings." });
    expect(await screen.findByText(/Couldn't prepare GE 11/)).toBeInTheDocument();
    expect(screen.queryByText(/Switching to GE 11/)).toBeNull();
  });

  it('shows no switching line when no switch is waiting', async () => {
    (window as any).loadkit.launchProfile = { view: vi.fn(async () => managedView), setUser: vi.fn() };
    render(<GameDetails entry={{ ...game([]), installed: { appId: '123', name: 'G', installDir: '/g', store: 'gog' } as any }} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn(() => new Promise(() => {})) as any} />);
    await openLaunch();
    await screen.findByText('Applies the next time you play.');
    fireEvent.click(screen.getByText('Play'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Switching to/)).toBeNull();
  });
});

describe('GameDetails pin button', () => {
  function pinBridge(initial: string[], opts: { reject?: boolean } = {}) {
    let keys = initial;
    const subs = new Set<(k: string[]) => void>();
    const setGamePinned = vi.fn(async (key: string, on: boolean) => {
      if (opts.reject) throw new Error('pin-unavailable');
      keys = on ? [key, ...keys.filter((k) => k !== key)] : keys.filter((k) => k !== key);
      subs.forEach((cb) => cb(keys));
    });
    Object.assign((window as any).loadkit, {
      getPinnedGames: vi.fn(async () => keys),
      setGamePinned,
      onPinnedGamesChanged: vi.fn((cb: (k: string[]) => void) => { subs.add(cb); cb(keys); return () => subs.delete(cb); }),
    });
    return { setGamePinned };
  }
  const show = () => render(<GameDetails entry={game([])} onOpenRecipe={vi.fn()} onBack={vi.fn()} onLaunch={vi.fn()} />);

  it('toggles Pin and Unpin from the list main delivers', async () => {
    const { setGamePinned } = pinBridge([]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Pin' }));
    expect(setGamePinned).toHaveBeenCalledWith('steam:47780', true);
    fireEvent.click(await screen.findByRole('button', { name: 'Unpin' }));
    expect(setGamePinned).toHaveBeenLastCalledWith('steam:47780', false);
    expect(await screen.findByRole('button', { name: 'Pin' })).toBeInTheDocument();
  });

  it('starts as Unpin for an already pinned game', async () => {
    pinBridge(['steam:47780']);
    show();
    expect(await screen.findByRole('button', { name: 'Unpin' })).toBeInTheDocument();
  });

  it('on a refused pin it says so and the button keeps saying Pin', async () => {
    pinBridge([], { reject: true });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Pin' }));
    expect(await screen.findByText("Couldn't pin right now")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin' })).toBeInTheDocument();
  });
});

// Half-Life's Mods tab comes from the default seam: Loadkit's own They Hunger panel, then any other
// mod recipes. The old They Hunger recipe is hidden everywhere.
describe('Half-Life mods (default seam)', () => {
  const tabLabels = () => Array.from(document.querySelectorAll('nav[aria-label="Game sections"] button')).map((b) => b.textContent);
  const halfLife = (recipes: RecipeEntry[]): LibraryGame => ({
    installed: { appId: '70', name: 'Half-Life', installDir: '/games/Half-Life', store: 'steam' },
    game: { id: 'half-life', name: 'Half-Life', art: {}, recipes: [] },
    applicableRecipes: recipes,
  });
  const theyHungerRecipe = recipe({ id: 'loadkit:they-hunger', category: 'mod', title: 'They Hunger (old recipe)' });
  const otherMod = recipe({ id: 'poke', category: 'mod', title: 'Poke646 (recipe)' });
  const INSTALL = 'a'.repeat(64);
  const modView = (modId: string, title: string, over: Record<string, unknown> = {}) => ({
    installationId: INSTALL, modId, title, status: 'absent', canImport: true, canDownload: true, canLaunch: false, canRemove: false, canRecover: false,
    inSteam: false, catalogState: 'listed', ...over,
  });
  const HUNGER = modView('they-hunger', 'They Hunger', { status: 'installed', canLaunch: true, canRemove: true, canDownload: true, tested: { tested: true } });
  const POKE = modView('poke646', 'Poke646');
  const mount = (props: Record<string, unknown>) => render(<GameDetails onOpenRecipe={vi.fn()} onBack={vi.fn()} {...props as any} />);
  const withMods = (views: unknown[], library: string[] = ['they-hunger']) => {
    mockedLoadkit().mods = {
      list: vi.fn(async () => views), libraryMods: vi.fn(async () => library), cancel: vi.fn(async () => undefined),
      steamChangeResult: vi.fn(async () => null), dismissSteamChangeResult: vi.fn(async () => undefined),
      addToLibrary: vi.fn(async () => undefined), removeFromLibrary: vi.fn(async () => undefined),
    };
  };

  beforeEach(() => withMods([HUNGER, POKE]));

  it('shows Overview and Mods (a count of the catalogued mods), and no Fixes tab when Half-Life has no real fixes', async () => {
    mount({ entry: halfLife([theyHungerRecipe]) });
    await waitFor(() => expect(tabLabels()).toEqual(['Overview', 'Mods2', 'Benchmark', 'Guides']));
    expect(screen.queryByText(/no fixes, patches or mods/i)).toBeNull();
  });

  it('shows Fixes too when there are real fixes, without the old They Hunger recipe, and counts other mod recipes with the catalog', async () => {
    mount({ tab: 'fixes', entry: halfLife([recipe({ id: 'f' }), theyHungerRecipe, otherMod]) });
    await waitFor(() => expect(tabLabels()).toEqual(['Overview', 'Fixes1', 'Mods3', 'Benchmark', 'Guides']));
    expect(screen.getByText('Recipe f')).toBeInTheDocument();
    expect(screen.queryByText('Poke646 (recipe)')).toBeNull();
    expect(screen.queryByText('They Hunger (old recipe)')).toBeNull();
  });

  it('lists a row for every catalogued mod on the Mods tab, with other mod recipes under More mods', async () => {
    mount({ entry: halfLife([theyHungerRecipe, otherMod]) });
    expect(await screen.findByText(/They Hunger installed\. 2 more you can add\./)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Mods' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See Mods' }));
    expect(screen.getByRole('button', { name: /^Mods/ })).toHaveAttribute('aria-current', 'page');
    const tab = screen.getByRole('region', { name: 'Mods' });
    expect(within(tab).getByRole('article', { name: 'They Hunger' })).toBeInTheDocument();
    expect(within(tab).getByRole('article', { name: 'Poke646' })).toBeInTheDocument();
    expect(screen.getByText('More mods')).toBeInTheDocument();
    expect(screen.getByText('Poke646 (recipe)')).toBeInTheDocument();
    expect(screen.queryByText('They Hunger (old recipe)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(screen.queryByRole('region', { name: 'Mods' })).toBeNull();
  });

  it('opens straight on Mods from a tab: mods deep link', async () => {
    mount({ tab: 'mods', entry: halfLife([theyHungerRecipe]) });
    expect(await screen.findByRole('article', { name: 'They Hunger' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Mods/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText('More mods')).toBeNull();
  });

  it('L1/R1 reach the Mods tab', async () => {
    mount({ entry: halfLife([recipe({ id: 'f' }), theyHungerRecipe]) });
    await waitFor(() => expect(tabLabels()).toContain('Mods2'));
    const current = () => document.querySelector('[aria-current="page"]')?.textContent;
    act(() => dispatchTab(1)); act(() => dispatchTab(1));
    expect(current()).toBe('Mods2');
    expect(await screen.findByRole('article', { name: 'They Hunger' })).toBeInTheDocument();
    act(() => dispatchTab(-1));
    expect(current()).toBe('Fixes1');
  });

  it('hides the Mods tab while the catalog has no mods and no other mod recipes', async () => {
    withMods([]);
    mount({ entry: halfLife([theyHungerRecipe]) });
    await waitFor(() => expect(mockedLoadkit().mods.list).toHaveBeenCalled());
    expect(tabLabels()).toEqual(['Overview', 'Benchmark', 'Guides']);
  });

  it('opens a mod’s own page from its row: an entry for the mod, whether or not it is in your library, and Back returns to this tab', async () => {
    const onOpenGame = vi.fn();
    mount({ tab: 'mods', entry: halfLife([]), onOpenGame });
    fireEvent.click(await screen.findByRole('button', { name: 'Poke646' }));
    expect(onOpenGame).toHaveBeenCalledWith(expect.objectContaining({
      installed: null, owned: { appId: 'poke646', name: 'Poke646', store: 'mod' },
      mod: expect.objectContaining({ inLibrary: false, halfLifeInstalled: true, catalogState: 'listed' }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'They Hunger' }));
    expect(onOpenGame).toHaveBeenLastCalledWith(expect.objectContaining({
      installed: expect.objectContaining({ appId: 'they-hunger', store: 'mod', installDir: '/games/Half-Life' }),
      mod: expect.objectContaining({ inLibrary: true }),
    }));
  });

  it('routes a mod’s entry to the mod page, not the game page', async () => {
    mockedLoadkit().mods.libraryMods = vi.fn(async () => ['poke646']);
    const entry: GameLibraryEntry = { installed: null, owned: { appId: 'poke646', name: 'Poke646', store: 'mod' }, game: null, applicableRecipes: [],
      mod: { inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', art: {} } };
    mount({ entry });
    expect(await screen.findByText('Mod · Half-Life')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Poke646' })).toBeInTheDocument();
    expect(screen.queryByText(/Native versions/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install in Steam' })).toBeNull();
  });

  describe('when the mods cannot be read', () => {
    const unavailable = 'Mod information is unavailable. Choose your Steam folder or try again.';
    beforeEach(() => { mockedLoadkit().mods.list = vi.fn(async () => { throw new Error('Steam could not be found. Choose its folder.'); }); });

    it('on SteamOS the Mods tab stays, with the alert, Choose Steam folder and Try again, instead of vanishing', async () => {
      mount({ entry: halfLife([]) });
      await waitFor(() => expect(tabLabels()).toEqual(['Overview', 'Mods1', 'Benchmark', 'Guides']));
      expect(screen.getByText('Mod information is unavailable right now.')).toBeInTheDocument(); // the Overview card
      fireEvent.click(screen.getByRole('button', { name: /^Mods/ }));
      const tab = within(screen.getByRole('region', { name: 'Mods' }));
      expect(tab.getByRole('alert')).toHaveTextContent(unavailable);
      expect(tab.getByRole('button', { name: 'Choose Steam folder' })).toHaveAttribute('data-focusable', 'true');
      expect(tab.getByRole('button', { name: 'Try again' })).toHaveAttribute('data-focusable', 'true');
      await waitFor(() => expect(doesFocusableExist('mods-tab::steam-folder')).toBe(true));
      await waitFor(() => expect(doesFocusableExist('mods-tab::retry')).toBe(true));
      expect(nodelessFocusableKeys()).toEqual([]);
    });

    it('Try again reads the mods again, and the rows come back when that works', async () => {
      mount({ entry: halfLife([]), tab: 'mods' });
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(mockedLoadkit().mods.list).toHaveBeenCalledTimes(2));
      mockedLoadkit().mods.list = vi.fn(async () => [HUNGER, POKE]);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('article', { name: 'They Hunger' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(tabLabels()).toEqual(['Overview', 'Mods2', 'Benchmark', 'Guides']);
    });

    it('Choose Steam folder asks for the folder, and reads again once one was chosen', async () => {
      const chooseSteamRoot = vi.fn(async () => true);
      mockedLoadkit().mods.chooseSteamRoot = chooseSteamRoot;
      mount({ entry: halfLife([]), tab: 'mods' });
      fireEvent.click(await screen.findByRole('button', { name: 'Choose Steam folder' }));
      await waitFor(() => expect(chooseSteamRoot).toHaveBeenCalledOnce());
      await waitFor(() => expect(mockedLoadkit().mods.list).toHaveBeenCalledTimes(2));
    });

    it('off SteamOS there is no alert and no Mods tab, only the plain state', async () => {
      const store = getDefaultStore();
      store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1, height: 1 } } as never);
      try {
        mount({ entry: halfLife([]) });
        await waitFor(() => expect(mockedLoadkit().mods.list).toHaveBeenCalled());
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
        expect(tabLabels()).toEqual(['Overview', 'Benchmark', 'Guides']);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText(unavailable)).toBeNull();
      } finally {
        store.set(platformAtom, { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } } as never);
      }
    });
  });

  it('gives a mod’s page Half-Life’s art for what the mod has no verified image of, and its own for what it has', async () => {
    const onOpenGame = vi.fn();
    const withArt = { ...halfLife([]), game: { id: 'half-life', name: 'Half-Life', art: { 'hero-wide': { url: 'loadkit-art:///hl/hero.jpg' }, 'cover-2:3': { url: 'loadkit-art:///hl/cover.jpg' } }, recipes: [] } };
    mockedLoadkit().mods.list = vi.fn(async () => [{ ...HUNGER, about: { authors: [], summary: '', sourceUrl: '', sizeBytes: 1, artwork: { cover: 'loadkit-art:///cache/tiles/c.img' } } }]);
    mount({ tab: 'mods', entry: withArt, onOpenGame });
    fireEvent.click(await screen.findByRole('button', { name: 'They Hunger' }));
    expect(onOpenGame.mock.calls[0][0].mod.art).toEqual({ 'cover-2:3': { url: 'loadkit-art:///cache/tiles/c.img' }, 'hero-wide': { url: 'loadkit-art:///hl/hero.jpg' } });
  });

  it('leaves other games alone: their mod recipes stay in Fixes and nothing asks main for mods', () => {
    mount({ tab: 'fixes', entry: game([otherMod]) });
    expect(tabLabels()).toEqual(['Overview', 'Fixes1', 'Benchmark', 'Guides']);
    expect(screen.getByText('Poke646 (recipe)')).toBeInTheDocument();
    expect(mockedLoadkit().mods.list).not.toHaveBeenCalled();
  });
});
