import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { GameLibraryEntry } from '@shared/types';
import type { RigResultsResponse } from '@shared/bench-types';
import { Home } from './Home';
import { __resetHomeGamesCache } from '../lib/useHomeGames';
import { manualModeAtom } from '../input/inputMode';
import { nodelessFocusableKeys } from '../input/navTrace';

init({ debug: false, visualDebug: false });

const win = window as unknown as { loadkit?: unknown };
afterEach(() => { delete win.loadkit; __resetHomeGamesCache(); });

const game = (appId: string, name: string, slug?: string): GameLibraryEntry => ({
  installed: { appId, name, installDir: `/games/${name}`, store: 'steam' },
  game: slug ? ({ id: slug, name, art: {} } as never) : null,
  applicableRecipes: [],
});

const LIBRARY = [game('1', 'Hades II', 'hades-ii'), game('2', 'Balatro', 'balatro'), game('3', 'Celeste')];
const MINUTES_AGO = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function mockBridge(opts: { recents?: { key: string; at: string }[]; results?: Record<string, RigResultsResponse> } = {}) {
  win.loadkit = {
    getGameLibrary: vi.fn(async () => LIBRARY),
    getGameRecents: vi.fn(async () => opts.recents ?? [
      { key: 'steam:1', at: MINUTES_AGO(120) },
      { key: 'steam:2', at: MINUTES_AGO(60 * 30) },
      { key: 'steam:99', at: MINUTES_AGO(5) }, // since uninstalled: must drop out
    ]),
    benchmark: { results: vi.fn(async (slug: string) => opts.results?.[slug] ?? { status: 'none', rejected: 0, runnable: true }) },
  };
}

const apps = [{ id: 'netflix', name: 'Netflix', url: 'x', category: 'Entertainment', art: {} }];
const focused = () => document.querySelector('.is-focused');

function renderHome(props: Partial<Parameters<typeof Home>[0]> = {}, store = createStore()) {
  const onOpenGame = vi.fn();
  const onLaunchGame = vi.fn();
  render(
    <Provider store={store}>
      <Home entries={apps} recent={[{ slug: 'netflix', at: '2026-09-20' }]} favorites={[]} onOpen={() => {}}
        onOpenGame={onOpenGame} onLaunchGame={onLaunchGame} {...props} />
    </Provider>,
  );
  return { onOpenGame, onLaunchGame };
}

describe('Home, games first', () => {
  // On the Steam Machine the launch log was empty (games are started from Steam), so Home showed
  // no games at all. Steam's own LastPlayed now counts.
  it('leads with a game last played from Steam, with nothing in Loadkit’s own launch log', async () => {
    const played = { ...LIBRARY[2], installed: { ...LIBRARY[2].installed, lastPlayedAt: MINUTES_AGO(90) } } as GameLibraryEntry;
    win.loadkit = {
      getGameLibrary: vi.fn(async () => [LIBRARY[0], LIBRARY[1], played]),
      getGameRecents: vi.fn(async () => []),
      benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
    };
    renderHome();
    const hero = await screen.findByTestId('home-hero');
    expect(within(hero).getByRole('heading', { name: 'Celeste' })).toBeInTheDocument();
    expect(hero).toHaveTextContent(/Last played 1 h ago/);
  });

  it('shows synced Steam playtime on the hero, and nothing when unknown or zero', async () => {
    const withTime = (minutes?: number): GameLibraryEntry => ({
      ...game('7', 'Celeste'), owned: { appId: '7', name: 'Celeste', ...(minutes === undefined ? {} : { playtimeMinutes: minutes }) },
    });
    for (const [minutes, expected] of [[2460, /41 h played/], [0, null], [undefined, null]] as const) {
      win.loadkit = {
        getGameLibrary: vi.fn(async () => [withTime(minutes)]),
        getGameRecents: vi.fn(async () => [{ key: 'steam:7', at: MINUTES_AGO(5) }]),
        benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
      };
      __resetHomeGamesCache();
      const { unmount } = render(<Provider store={createStore()}><Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={vi.fn()} onLaunchGame={vi.fn()} /></Provider>);
      const hero = await screen.findByTestId('home-hero');
      if (expected) expect(hero).toHaveTextContent(expected); else expect(hero).not.toHaveTextContent(/played$|\d+ (h|min) played/);
      unmount();
    }
  });

  it('takes the newer of Loadkit’s launch log and Steam’s LastPlayed for each game', async () => {
    // Hades II: logged 2 h ago, but Steam saw it 10 min ago. Balatro: logged 1 h ago only.
    const hades = { ...LIBRARY[0], installed: { ...LIBRARY[0].installed, lastPlayedAt: MINUTES_AGO(10) } } as GameLibraryEntry;
    win.loadkit = {
      getGameLibrary: vi.fn(async () => [hades, LIBRARY[1], LIBRARY[2]]),
      getGameRecents: vi.fn(async () => [{ key: 'steam:2', at: MINUTES_AGO(60) }, { key: 'steam:1', at: MINUTES_AGO(120) }]),
      benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
    };
    renderHome();
    const hero = await screen.findByTestId('home-hero');
    expect(within(hero).getByRole('heading', { name: 'Hades II' })).toBeInTheDocument();
    expect(hero).toHaveTextContent(/Last played 10 min ago/);
  });

  it('leads with the last game played and focuses Resume, so one press of A starts it', async () => {
    mockBridge();
    const { onLaunchGame } = renderHome();
    const hero = await screen.findByTestId('home-hero');
    expect(within(hero).getByRole('heading', { name: 'Hades II' })).toBeInTheDocument();
    expect(hero).toHaveTextContent(/Continue playing · Last played 2 h ago · Steam/);
    await waitFor(() => expect(focused()?.textContent).toContain('Resume'));
    fireEvent.click(within(hero).getByRole('button', { name: /Resume/ }));
    expect(onLaunchGame).toHaveBeenCalledWith(LIBRARY[0]);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  // Home's Resume discarded the launch result, so a failed automatic fix was silent here while the
  // Games tile said so. Same one line, under Resume.
  it('shows the one-line notice under Resume when a fix could not be applied', async () => {
    mockBridge();
    const onLaunchGame = vi.fn(async () => ({ ok: true, notice: 'A fix could not be applied - the game launched anyway.' }));
    renderHome({ onLaunchGame });
    const hero = await screen.findByTestId('home-hero');
    fireEvent.click(within(hero).getByRole('button', { name: /Resume/ }));
    expect(await within(hero).findByText('A fix could not be applied - the game launched anyway.')).toBeInTheDocument();
  });

  it('has exactly one action in the banner (the reason the old one was removed)', async () => {
    mockBridge();
    renderHome();
    const hero = await screen.findByTestId('home-hero');
    expect(within(hero).getAllByRole('button')).toHaveLength(1);
  });

  it('shows recently played games, newest first, dropping ones since uninstalled; a tile opens the game', async () => {
    mockBridge();
    const { onOpenGame } = renderHome();
    const shelf = (await screen.findByRole('heading', { name: 'Recently played' })).closest('section')!;
    const tiles = within(shelf).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual([expect.stringContaining('Hades II'), expect.stringContaining('Balatro')]);
    fireEvent.click(tiles[1]);
    expect(onOpenGame).toHaveBeenCalledWith(LIBRARY[1]);
    // The apps preview keeps its place below.
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument();
  });

  it('puts fps on a tile only when the game has been measured on this rig', async () => {
    mockBridge({
      results: {
        balatro: { status: 'ok', result: { passes: 3, fpsAvg: 144, fps1Low: 120, frametimeP50Ms: 6.9, frameCapHz: null, settings: {}, measuredAt: '2026-09-18T10:00:00Z', runId: 'r', bundleHash: 'h', rejected: 0 } },
      },
    });
    renderHome();
    const shelf = (await screen.findByRole('heading', { name: 'Recently played' })).closest('section')!;
    await waitFor(() => expect(within(shelf).getByTitle('144 fps average on this rig')).toBeInTheDocument());
    // Hades II has no result: no pill, and no "Untested" either.
    expect(within(within(shelf).getAllByRole('button')[0]).queryByTitle(/fps average/)).toBeNull();
    expect(within(shelf).queryByText(/Untested/)).toBeNull();
  });

  // A capped result measures the display, not the rig: no Great/Playable/Rough colour, and the
  // number reads as a floor, the same as the readout card.
  it('shows a capped result on a tile as at least N with the neutral dot', async () => {
    mockBridge({
      results: {
        balatro: { status: 'ok', result: { passes: 3, fpsAvg: 59.9, fps1Low: 58, frametimeP50Ms: 16.7, frameCapHz: 60, settings: {}, measuredAt: '2026-09-18T10:00:00Z', runId: 'r', bundleHash: 'h', rejected: 0 } },
      },
    });
    renderHome();
    const shelf = (await screen.findByRole('heading', { name: 'Recently played' })).closest('section')!;
    const pill = await within(shelf).findByTitle('at least 60 fps on this rig (capped at the display)');
    expect(pill.textContent).toBe('≥60');
    const dot = pill.querySelector('span')!;
    expect(dot.className).toContain('bg-muted');
    expect(dot.className).not.toMatch(/bg-(great|playable|rough)/);
  });

  it('has no banner and focuses the first shelf when nothing has been played yet', async () => {
    mockBridge({ recents: [] });
    renderHome();
    // Installed games lead, games first; the apps preview keeps its place below.
    await waitFor(() => expect(focused()?.textContent).toContain('Hades II'));
    expect(screen.queryByTestId('home-hero')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Installed here' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument();
  });

  it('shows no banner when the caller cannot launch games (no dead Resume button)', async () => {
    mockBridge();
    renderHome({ onLaunchGame: undefined });
    await screen.findByRole('heading', { name: 'Recently played' });
    expect(screen.queryByTestId('home-hero')).toBeNull();
  });

  it('collapses the banner to a slim bar on handheld', async () => {
    mockBridge();
    const store = createStore();
    store.set(manualModeAtom, 'handheld');
    renderHome({}, store);
    const hero = await screen.findByTestId('home-hero');
    expect(hero.getAttribute('style') ?? '').not.toContain('height');
    expect(within(hero).getByRole('button', { name: /Resume/ })).toBeInTheDocument();
  });

  it('shows a capped result in the slim bar as at least N fps with the neutral Capped chip', async () => {
    mockBridge({
      results: {
        'hades-ii': { status: 'ok', result: { passes: 3, fpsAvg: 59.9, fps1Low: 58, frametimeP50Ms: 16.7, frameCapHz: 60, settings: {}, measuredAt: '2026-09-18T10:00:00Z', runId: 'r', bundleHash: 'h', rejected: 0 } },
      },
    });
    const store = createStore();
    store.set(manualModeAtom, 'handheld');
    renderHome({}, store);
    const hero = await screen.findByTestId('home-hero');
    const chip = await within(hero).findByTestId('rig-verdict');
    expect(chip.textContent).toBe('at least 60 fps');
    expect(chip.className).toContain('bg-rig-track'); // rig-ui's neutral capped tone
    expect(chip.className).not.toMatch(/great|playable|rough/);
  });

  it('keeps the verdict colour and plain N fps in the slim bar for an uncapped result', async () => {
    mockBridge({
      results: {
        'hades-ii': { status: 'ok', result: { passes: 3, fpsAvg: 144, fps1Low: 120, frametimeP50Ms: 6.9, frameCapHz: null, settings: {}, measuredAt: '2026-09-18T10:00:00Z', runId: 'r', bundleHash: 'h', rejected: 0 } },
      },
    });
    const store = createStore();
    store.set(manualModeAtom, 'handheld');
    renderHome({}, store);
    const chip = await within(await screen.findByTestId('home-hero')).findByTestId('rig-verdict');
    expect(chip.textContent).toBe('144 fps');
  });

  it('renders "Loadkit can help with" with a badge, and opens the game on select', async () => {
    mockBridge();
    const fix = (id: string) => ({ id, title: id, category: 'fix', riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [] } as never);
    (win.loadkit as any).getGameLibrary = vi.fn(async () => [{ ...LIBRARY[2], applicableRecipes: [fix('a'), fix('b')] }]);
    const { onOpenGame } = renderHome();
    expect(await screen.findByRole('heading', { name: 'Loadkit can help with' })).toBeInTheDocument();
    expect(screen.getByText('2 FIXES')).toBeInTheDocument();
    const shelf = screen.getByRole('heading', { name: 'Loadkit can help with' }).closest('section')!;
    // Every tile on the shelf owns a mounted node: no node-less registration to steal D-pad focus.
    expect(nodelessFocusableKeys()).toEqual([]);
    fireEvent.click(within(shelf).getByRole('button', { name: /Celeste/ }));
    expect(onOpenGame).toHaveBeenCalledWith(expect.objectContaining({ applicableRecipes: expect.any(Array) }));
  });

  it('hides the shelf when nothing qualifies, leaving no nodeless focusable', async () => {
    mockBridge();
    renderHome();
    await screen.findAllByText('Hades II');
    expect(screen.queryByRole('heading', { name: 'Loadkit can help with' })).toBeNull();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  // Counts on the shelf come from the cached library scan, which Home keeps for minutes. A new
  // signed catalog changes which games have fixes; a failed rescan means none of the shown fixes
  // can be trusted (the Games tab drops them the same way, via withoutCatalogGuidance).
  describe('"Loadkit can help with" stays current', () => {
    const fix = (id: string) => ({ id, title: id, category: 'fix', riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [] } as never);
    const signed = { mode: 'signed', source: 'live' } as never;
    const withFixes = (n: number) => [{ ...LIBRARY[2], catalogStatus: signed, applicableRecipes: Array.from({ length: n }, (_, i) => fix(`f${i}`)) }];
    let changed: (() => void) | undefined;
    let catalog = { mode: 'verified', source: 'signed-cache', version: 7, refreshing: false };
    const bridge = (library: () => Promise<GameLibraryEntry[]>) => {
      catalog = { mode: 'verified', source: 'signed-cache', version: 7, refreshing: false };
      mockBridge();
      Object.assign(win.loadkit as object, {
        getGameLibrary: vi.fn(library),
        getGameCatalogStatus: vi.fn(async () => catalog),
        onGameCatalogChanged: vi.fn((l: () => void) => { changed = l; return () => { changed = undefined; }; }),
      });
    };
    const scans = () => (win.loadkit as { getGameLibrary: { mock: { calls: unknown[] } } }).getGameLibrary.mock.calls.length;
    const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    it('rescans when a new catalog arrives', async () => {
      let lib = withFixes(2);
      bridge(async () => lib);
      renderHome();
      expect(await screen.findByText('2 FIXES')).toBeInTheDocument();
      lib = withFixes(3);
      catalog = { ...catalog, version: 8 };
      changed!();
      expect(await screen.findByText('3 FIXES')).toBeInTheDocument();
    });

    // Main announces a change when a scheduled refresh starts and again when it ends, even when
    // nothing new arrived. Each used to cost a full library scan — every store and network library.
    it('does not rescan for a refresh that brought nothing new', async () => {
      bridge(async () => withFixes(2));
      renderHome();
      await screen.findByText('2 FIXES');
      expect(scans()).toBe(1);
      catalog = { ...catalog, refreshing: true };
      changed!(); await flush();
      catalog = { ...catalog, refreshing: false };
      changed!(); await flush();
      expect(scans()).toBe(1);
    });

    it('rescans on return to Home when the catalog changed while it was away', async () => {
      let lib = withFixes(2);
      bridge(async () => lib);
      const first = render(<Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={() => {}} />);
      await screen.findByText('2 FIXES');
      first.unmount();
      lib = withFixes(3);
      catalog = { ...catalog, version: 8 };
      render(<Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={() => {}} />);
      expect(await screen.findByText('3 FIXES')).toBeInTheDocument();
    });

    it('a return to Home with the same catalog reuses the cached scan', async () => {
      bridge(async () => withFixes(2));
      const first = render(<Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={() => {}} />);
      await screen.findByText('2 FIXES');
      first.unmount();
      render(<Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={() => {}} />);
      await flush();
      expect(scans()).toBe(1);
    });

    it('drops the shelf when a rescan fails, rather than showing fixes it can no longer vouch for', async () => {
      let fail = false;
      bridge(async () => { if (fail) throw new Error('scan failed'); return withFixes(2); });
      renderHome();
      expect(await screen.findByText('2 FIXES')).toBeInTheDocument();
      fail = true;
      catalog = { ...catalog, version: 8 };
      changed!();
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Loadkit can help with' })).toBeNull());
      expect(nodelessFocusableKeys()).toEqual([]);
    });

    it('stops listening on unmount', async () => {
      bridge(async () => withFixes(2));
      const { unmount } = render(<Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} onOpenGame={() => {}} />);
      await screen.findByText('2 FIXES');
      unmount();
      expect(changed).toBeUndefined();
    });
  });
});

function pinBridge(initial: string[], opts: { reject?: boolean; hold?: Promise<void> } = {}) {
  let keys = initial;
  const subs = new Set<(k: string[]) => void>();
  const setGamePinned = vi.fn(async (key: string, on: boolean) => {
    if (opts.reject) throw new Error('pin-unavailable');
    keys = on ? [key, ...keys.filter((k) => k !== key)] : keys.filter((k) => k !== key);
    subs.forEach((cb) => cb(keys));
    await opts.hold; // main pushes the shrunk list first, then spends up to seconds on the network send
  });
  Object.assign(win.loadkit as object, {
    getPinnedGames: vi.fn(async () => keys),
    setGamePinned,
    onPinnedGamesChanged: vi.fn((cb: (k: string[]) => void) => { subs.add(cb); cb(keys); return () => subs.delete(cb); }),
  });
  return { setGamePinned };
}

describe('Home, Pinned shelf', () => {
  it('has no Pinned shelf when nothing is pinned', async () => {
    mockBridge();
    pinBridge([]);
    renderHome();
    await screen.findByRole('heading', { name: 'Recently played' });
    expect(screen.queryByRole('heading', { name: 'Pinned' })).toBeNull();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('lists pinned games newest first, after Recently played; a tile opens the game', async () => {
    mockBridge();
    pinBridge(['steam:3', 'steam:2', 'steam:99']); // 99 is not in the library: no tile
    const { onOpenGame } = renderHome();
    const heading = await screen.findByRole('heading', { name: 'Pinned' });
    const tiles = within(heading.closest('section')!).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual([expect.stringContaining('Celeste'), expect.stringContaining('Balatro')]);
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf('Pinned')).toBe(headings.indexOf('Recently played') + 1);
    fireEvent.click(tiles[0]);
    expect(onOpenGame).toHaveBeenCalledWith(LIBRARY[2]);
  });

  it('unpinning the last pinned game hands focus off on the render that drops the shelf, not after the request', async () => {
    mockBridge();
    let release!: () => void;
    const { setGamePinned } = pinBridge(['steam:3'], { hold: new Promise<void>((r) => { release = r; }) });
    renderHome();
    const heading = await screen.findByRole('heading', { name: 'Pinned' });
    const tile = within(heading.closest('section')!).getByRole('button');
    act(() => { tile.focus(); });
    fireEvent.contextMenu(tile, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }));
    expect(setGamePinned).toHaveBeenCalledWith('steam:3', false);
    // The request is still pending; the shelf is already gone and focus already on a real control.
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Pinned' })).toBeNull());
    await waitFor(() => expect(focused()).not.toBeNull());
    const landed = focused();
    expect(landed!.tagName).toBe('BUTTON');
    // The user moves on; the request finishing later must not pull focus back.
    const other = screen.getAllByRole('button').find((b) => b !== landed && b.getAttribute('data-focusable') === 'true')!;
    act(() => { other.focus(); fireEvent.mouseEnter(other); });
    const afterMove = focused();
    await act(async () => { release(); });
    expect(focused()).toBe(afterMove);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('shows a notice and keeps the shelf when an unpin is refused', async () => {
    mockBridge();
    pinBridge(['steam:3'], { reject: true });
    renderHome();
    const heading = await screen.findByRole('heading', { name: 'Pinned' });
    fireEvent.contextMenu(within(heading.closest('section')!).getByRole('button'), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }));
    expect(await screen.findByText("Couldn't unpin right now")).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pinned' })).toBeInTheDocument();
  });
});

const modEntry = (modId: string, title: string, over: { installed?: boolean; inLibrary?: boolean } = {}): GameLibraryEntry => {
  const mod = { inLibrary: over.inLibrary ?? true, halfLifeInstalled: true, catalogState: 'listed' as const, art: {} };
  return over.installed === false
    ? { installed: null, owned: { appId: modId, name: title, store: 'mod' }, game: null, applicableRecipes: [], mod }
    : { installed: { appId: modId, name: title, installDir: '/hl', store: 'mod' }, game: null, applicableRecipes: [], mod };
};

describe('Home, Mods shelf', () => {
  const withMods = (mods: GameLibraryEntry[], recents: { key: string; at: string }[] = []) => {
    mockBridge({ recents });
    (win.loadkit as { getGameLibrary: unknown }).getGameLibrary = vi.fn(async () => [...LIBRARY, ...mods]);
  };
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

  it('has no Mods shelf when the library has no mods', async () => {
    mockBridge();
    renderHome();
    await screen.findByRole('heading', { name: 'Recently played' });
    expect(screen.queryByRole('heading', { name: 'Mods' })).toBeNull();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('lists the mods in your library after Pinned, and a tile opens the mod page', async () => {
    withMods([modEntry('poke646', 'Poke646', { installed: false }), modEntry('they-hunger', 'They Hunger')]); // main sorts by name
    pinBridge(['steam:3']);
    const { onOpenGame } = renderHome();
    const heading = await screen.findByRole('heading', { name: 'Mods' });
    expect(headings().indexOf('Mods')).toBe(headings().indexOf('Pinned') + 1);
    const tiles = within(heading.closest('section')!).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual([expect.stringContaining('Poke646'), expect.stringContaining('They Hunger')]);
    expect(tiles[0].textContent).toContain('Not on this device');
    expect(tiles[1].textContent).toContain('Mod · Half-Life');
    fireEvent.click(tiles[1]);
    expect(onOpenGame).toHaveBeenCalledWith(expect.objectContaining({ installed: expect.objectContaining({ appId: 'they-hunger', store: 'mod' }) }));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('calls a pinned mod’s page Mod details in the tile menu, and a pinned game’s Game details', async () => {
    withMods([modEntry('they-hunger', 'They Hunger')]);
    pinBridge(['mod:they-hunger', 'steam:3']);
    renderHome();
    const heading = await screen.findByRole('heading', { name: 'Pinned' });
    const tiles = within(heading.closest('section')!).getAllByRole('button');
    fireEvent.contextMenu(tiles[0], { clientX: 5, clientY: 5 });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Mod details', 'Unpin']);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.contextMenu(tiles[1], { clientX: 5, clientY: 5 });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Game details', 'Unpin']);
  });

  it('leaves out a mod that is installed here but no longer in the library', async () => {
    withMods([modEntry('they-hunger', 'They Hunger', { inLibrary: false })]);
    renderHome();
    await screen.findByRole('heading', { name: 'Installed here' });
    expect(screen.queryByRole('heading', { name: 'Mods' })).toBeNull();
  });

  it('keeps mods out of the game shelves and the game counts', async () => {
    withMods([modEntry('they-hunger', 'They Hunger')], [{ key: 'mod:they-hunger', at: MINUTES_AGO(1) }]);
    renderHome({ onOpenGames: vi.fn() });
    await screen.findByRole('heading', { name: 'Mods' });
    for (const name of ['Recently played', 'Installed here']) {
      const shelf = screen.queryByRole('heading', { name });
      if (shelf) expect(within(shelf.closest('section')!).queryByText(/They Hunger/)).toBeNull();
    }
    expect(screen.getByText('3 games')).toBeInTheDocument();
    expect(screen.queryByText(/Mod 1/)).toBeNull();
  });

  it('focuses a real mod tile when the Mods shelf is the first thing on Home', async () => {
    mockBridge({ recents: [] });
    (win.loadkit as { getGameLibrary: unknown }).getGameLibrary = vi.fn(async () => [modEntry('they-hunger', 'They Hunger')]);
    renderHome({ entries: [], recent: [] });
    await screen.findByRole('heading', { name: 'Mods' });
    await waitFor(() => expect(focused()?.textContent).toContain('They Hunger'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });
});
