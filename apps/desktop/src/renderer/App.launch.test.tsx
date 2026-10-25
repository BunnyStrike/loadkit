import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryGame } from '@shared/types';
import { App } from './App';
import { pendingModPlayAtom } from './lib/modPlay';

const h = vi.hoisted(() => {
  const archive = { kind: 'archive', artifact: { name: 'Patch', originUrl: 'https://example.test/p.zip', sha256: 'a'.repeat(64) } };
  const game = {
    installed: { store: 'steam', appId: '47780', name: 'Dead Space 2', installDir: '/games/ds2' },
    game: null,
    applicableRecipes: [{ id: 'fix', title: 'Fix', category: 'fix', riskClass: 'standard', steps: [archive], appliesTo: [], provenance: [], verifiedOn: [] }],
  };
  // A recipe that needs a person: from Home or Games it opens the pre-launch interstitial.
  const manualGame = { ...game, applicableRecipes: [{ ...game.applicableRecipes[0], id: 'hand', steps: [{ kind: 'manual', manualText: 'Pick DX11.' }] }] };
  // A mod's tile, installed here. It must never be started as a game.
  const modGame = { installed: { store: 'mod', appId: 'they-hunger', name: 'They Hunger', installDir: '/games/hl' }, game: null, applicableRecipes: [], mod: { inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', art: {} } };
  return { game: game as unknown as LibraryGame, manualGame: manualGame as unknown as LibraryGame, modGame: modGame as unknown as LibraryGame, results: [] as unknown[] };
});

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/TopBar', () => ({ TopBar: () => null }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
// Home's Resume, reduced to the two presses this file is about.
vi.mock('./screens/Library', () => ({
  Library: ({ onLaunchGame, onOpenGame }: { onLaunchGame: (g: LibraryGame) => Promise<unknown>; onOpenGame: (g: LibraryGame) => void }) => (
    <>
      <button onClick={() => { h.results.push(onLaunchGame(h.game)); }}>Resume</button>
      <button onClick={() => { h.results.push(onLaunchGame(h.game), onLaunchGame(h.game)); }}>Resume twice</button>
      <button onClick={() => { h.results.push(onLaunchGame(h.manualGame)); }}>Resume manual</button>
      <button onClick={() => { h.results.push(onLaunchGame(h.modGame)); }}>Resume mod</button>
      <button onClick={() => onOpenGame(h.manualGame)}>Open manual</button>
      <button onClick={() => onOpenGame(h.game)}>Open game</button>
    </>
  ),
}));
vi.mock('./screens/GameDetails', () => ({
  GameDetails: ({ entry, onLaunch, onOpenRecipe, tab }: { entry: LibraryGame; onLaunch: (g: LibraryGame) => Promise<unknown>;
    onOpenRecipe: (r: unknown, ctx: { installDir: string; gameKey: string }) => void; tab?: string }) => (
    <>
      <button onClick={() => { h.results.push(onLaunch(entry)); }}>Play from details</button>
      <button onClick={() => onOpenRecipe(entry.applicableRecipes[0], { installDir: '/games/ds2', gameKey: 'steam:47780' })}>Open recipe</button>
      <p>Details tab: {tab ?? 'overview'}</p>
      <p>Details of: {entry.installed ? `${entry.installed.store}:${entry.installed.appId}` : 'nothing installed'}</p>
    </>
  ),
}));
vi.mock('./screens/RecipeView', () => ({ RecipeView: ({ onBack }: { onBack: () => void }) => <button onClick={onBack}>Back from recipe</button> }));
vi.mock('./screens/PreLaunch', () => ({ PreLaunch: ({ onViewFixes }: { onViewFixes: () => void }) => (
  <><p>Pre-launch interstitial</p><button onClick={onViewFixes}>View fixes</button></>
) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const modStore = vi.hoisted(() => ({ current: undefined as undefined | ReturnType<typeof import('jotai').createStore> }));
function setup() {
  const apply = deferred<{ ok: boolean; appliedCount?: number; manualCount?: number; reason?: string }>();
  const loadkit = {
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })),
    getCatalog: vi.fn(async () => []), getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
    recipeApplyStatus: vi.fn(async () => ({ applied: false, canRevert: false, installState: 'not-installed', removedSinceApplied: false, updatedUpstream: false, automatable: true })),
    applyRecipe: vi.fn(() => apply.promise),
    launchGame: vi.fn(async () => ({ ok: true })),
  };
  (window as unknown as { loadkit: typeof loadkit }).loadkit = loadkit;
  modStore.current = createStore();
  render(<Provider store={modStore.current}><App /></Provider>);
  return { loadkit, apply };
}

beforeEach(() => { window.localStorage.clear(); h.results.length = 0; });

describe('App launch requests', () => {
  // Auto-apply can take a while (it may download), and nothing on the tile shows it is busy. A
  // second press used to start a second apply and launch the game twice.
  it('a second Play for the same game while the first is running does not launch it twice', async () => {
    const { loadkit, apply } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume twice' }));
    await waitFor(() => expect(loadkit.applyRecipe).toHaveBeenCalledTimes(1));
    await act(async () => { apply.resolve({ ok: true, appliedCount: 1, manualCount: 0 }); });
    await Promise.all(h.results);
    expect(loadkit.applyRecipe).toHaveBeenCalledTimes(1);
    expect(loadkit.launchGame).toHaveBeenCalledTimes(1);
    // Both presses get the same answer, so neither shows a false "Couldn't launch".
    expect(await h.results[1]).toEqual(await h.results[0]);
  });

  // Game Details already lists every fix. Its Play still auto-applies, but opening the
  // interstitial on top of the page that lists those fixes (whose "View fixes" returns to the same
  // page) is nagging, not helping.
  it('Play from Game Details launches without the interstitial', async () => {
    const { loadkit } = setup();
    loadkit.recipeApplyStatus.mockResolvedValue({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Open manual' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play from details' }));
    await act(async () => { await h.results[0]; });
    expect(loadkit.launchGame).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Pre-launch interstitial')).toBeNull();
  });

  // A mod is not a game: pressing Play on its tile opens its page, where the same Play (with its checks) runs. Nothing goes to the game launcher.
  it('Play on a mod’s tile opens the mod’s page and asks for it to be played there, never launching a game or applying a fix', async () => {
    const { loadkit } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume mod' }));
    expect(await screen.findByText('Details of: mod:they-hunger')).toBeTruthy();
    expect(modStore.current!.get(pendingModPlayAtom)).toMatchObject({ modId: 'they-hunger' });
    expect(loadkit.launchGame).not.toHaveBeenCalled();
    expect(loadkit.recipeApplyStatus).not.toHaveBeenCalled();
    expect(loadkit.applyRecipe).not.toHaveBeenCalled();
    expect(await h.results[0]).toEqual({ ok: true });
  });

  it('"View fixes" on the interstitial opens the game page on its Fixes tab', async () => {
    const { loadkit } = setup();
    loadkit.recipeApplyStatus.mockResolvedValue({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume manual' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View fixes' }));
    expect(await screen.findByText('Details tab: fixes')).toBeTruthy();
  });

  it('Back from a recipe returns to the game page on the Fixes tab', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Open game' }));
    expect(await screen.findByText('Details tab: overview')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open recipe' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back from recipe' }));
    expect(await screen.findByText('Details tab: fixes')).toBeTruthy();
  });

  it('Play from Home still opens the interstitial for a fix that needs a person', async () => {
    const { loadkit } = setup();
    loadkit.recipeApplyStatus.mockResolvedValue({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume manual' }));
    expect(await screen.findByText('Pre-launch interstitial')).toBeTruthy();
    expect(loadkit.launchGame).not.toHaveBeenCalled();
  });

  it('Escape (B) on the interstitial returns to Home without launching or dismissing anything', async () => {
    const { loadkit } = setup();
    loadkit.recipeApplyStatus.mockResolvedValue({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume manual' }));
    await screen.findByText('Pre-launch interstitial');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Pre-launch interstitial')).toBeNull());
    expect(screen.getByRole('button', { name: 'Resume manual' })).toBeTruthy();
    expect(loadkit.launchGame).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
  });

  // Home's launch used to discard requestLaunch's result, so its failure notice never arrived.
  it('Home gets the notice when the game launched but a fix could not be applied', async () => {
    const { apply } = setup();
    apply.resolve({ ok: false, reason: 'hash mismatch' });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await expect(h.results[0]).resolves.toMatchObject({ ok: true, notice: 'A fix could not be applied - the game launched anyway.' });
  });

  it('Game Details gets the notice too', async () => {
    const { loadkit, apply } = setup();
    apply.resolve({ ok: false, reason: 'hash mismatch' });
    loadkit.applyRecipe.mockImplementation(() => apply.promise);
    fireEvent.click(await screen.findByRole('button', { name: 'Open game' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play from details' }));
    await expect(h.results[0]).resolves.toMatchObject({ ok: true, notice: 'A fix could not be applied - the game launched anyway.' });
  });

  it('a press after the first launch finished launches again', async () => {
    const { loadkit, apply } = setup();
    apply.resolve({ ok: true, appliedCount: 1, manualCount: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await act(async () => { await h.results[0]; });
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await act(async () => { await h.results[1]; });
    expect(loadkit.launchGame).toHaveBeenCalledTimes(2);
  });
});
