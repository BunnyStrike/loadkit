import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, LoadkitApi } from '@shared/types';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { heroActionFocusAtom } from '../lib/heroFocus';
import { HOME_HERO_PRIMARY_FOCUS_KEY, HOME_HERO_DETAILS_FOCUS_KEY } from '../lib/focusKeys';
import { FeaturedHero } from './FeaturedHero';

init({ debug: false });

const entry = { id: 'hades', name: 'Hades', url: 'x', category: 'Action', subCategory: 'Roguelike',
  art: { 'cover-2:3': { url: 'c' } } };

const heroEntry = { id: 'hollow-knight', name: 'Hollow Knight', url: 'x', category: 'Metroidvania',
  art: { 'hero-wide': { url: 'h.jpg' }, 'logo-transparent': { url: 'l.png' } } };

function renderWith(value: typeof entry | AppEntry | null, onOpen: (e: AppEntry) => void = () => {}) {
  const store = createStore();
  store.set(focusedEntryAtom, value as AppEntry | null);
  render(
    <Provider store={store}>
      <FeaturedHero onOpen={onOpen} favoriteIds={[]} />
    </Provider>,
  );
  return store;
}

const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;

afterEach(() => {
  (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
  vi.restoreAllMocks();
});

describe('FeaturedHero', () => {
  beforeEach(() => {
    // Default: no window.loadkit (mirrors most render/test contexts) -> isInstalled can never
    // resolve true, so the primary action stays "Open" unless a test opts into a mock.
    delete (window as { loadkit?: LoadkitApi }).loadkit;
  });

  it('reflects the focused entry name and category', () => {
    renderWith(entry);
    expect(screen.getByText('Hades')).toBeInTheDocument();
    expect(screen.getByText(/Action/)).toBeInTheDocument();
  });

  it('always renders the data-hero inset marker, even with no focus', () => {
    const { container } = render(
      <Provider><FeaturedHero onOpen={() => {}} favoriteIds={[]} /></Provider>,
    );
    expect(container.querySelector('[data-hero]')).toBeTruthy();
  });

  it('renders hero-wide art as the backdrop and logo-transparent as the title when both are present', () => {
    renderWith(heroEntry as unknown as typeof entry);
    // logo image replaces the text name
    expect(screen.queryByText('Hollow Knight')).not.toBeInTheDocument();
    expect(screen.getByAltText('Hollow Knight')).toHaveAttribute('src', 'l.png');
  });

  it('falls back to the blurred cover + text name when no hero-wide/logo art exists (most seed entries today)', () => {
    renderWith(entry);
    expect(screen.getByText('Hades')).toBeInTheDocument();
    expect(screen.queryByAltText('Hades')).not.toBeInTheDocument();
  });

  it('without window.loadkit (or a not-installed entry), the primary action reads "Open" and navigates to Detail — it never claims Play', async () => {
    const onOpen = vi.fn();
    renderWith(entry, onOpen);
    // No window.loadkit at all in this test -> isInstalled can never resolve true.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Play' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(entry);
  });

  it('an installed entry flips the primary action to "Play", which launches directly instead of navigating', async () => {
    const isInstalled = vi.fn().mockResolvedValue(true);
    const launchApp = vi.fn().mockResolvedValue(undefined);
    const recordLaunch = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { loadkit: Partial<LoadkitApi> }).loadkit = { isInstalled, launchApp, recordLaunch };
    const onOpen = vi.fn();

    renderWith(entry, onOpen);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument());
    expect(isInstalled).toHaveBeenCalledWith(entry);

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(launchApp).toHaveBeenCalledWith(entry);
    // recordLaunch is chained after launchApp resolves (only a successful launch counts as a
    // play for the Recent shelf), so it lands a microtask later — wait for it.
    await waitFor(() => expect(recordLaunch).toHaveBeenCalledWith(entry.id));
    // Play launches directly — it must NOT also fall through to the Detail navigation.
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a FAILED launch does not record to Recent (a game that did not start never "played")', async () => {
    const isInstalled = vi.fn().mockResolvedValue(true);
    const launchApp = vi.fn().mockRejectedValue(new Error('launch failed'));
    const recordLaunch = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { loadkit: Partial<LoadkitApi> }).loadkit = { isInstalled, launchApp, recordLaunch };

    renderWith(entry, vi.fn());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(launchApp).toHaveBeenCalledWith(entry);
    // Give the rejected promise chain a tick to settle, then assert Recent was NOT touched.
    await Promise.resolve();
    await Promise.resolve();
    expect(recordLaunch).not.toHaveBeenCalled();
  });

  it('Details always navigates to Detail, regardless of installed state', async () => {
    const isInstalled = vi.fn().mockResolvedValue(true);
    (window as unknown as { loadkit: Partial<LoadkitApi> }).loadkit = {
      isInstalled, launchApp: vi.fn(), recordLaunch: vi.fn(),
    };
    const onOpen = vi.fn();
    renderWith(entry, onOpen);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onOpen).toHaveBeenCalledWith(entry);
  });

  it('sets heroActionFocusAtom to the focused button\'s exact live label, for ButtonHintBar to read', async () => {
    const store = renderWith(entry);
    expect(store.get(heroActionFocusAtom)).toBeNull();
    // Let this test's own tree finish mounting/registering with Norigin before calling
    // setFocus — see the later re-sync test's comment for why (a static focusKey reused across
    // tests in this file needs the previous instance's unregister to have actually landed).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument());

    setFocus(HOME_HERO_PRIMARY_FOCUS_KEY);
    // No window.loadkit in this test -> primary stays "Open".
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('Open'));

    setFocus(HOME_HERO_DETAILS_FOCUS_KEY);
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('Details'));
  });

  it('re-syncs heroActionFocusAtom from "Open" to "Play" if isInstalled resolves while the primary button is already focused', async () => {
    let resolveInstalled!: (v: boolean) => void;
    const isInstalled = vi.fn(() => new Promise<boolean>((resolve) => { resolveInstalled = resolve; }));
    (window as unknown as { loadkit: Partial<LoadkitApi> }).loadkit = {
      isInstalled, launchApp: vi.fn(), recordLaunch: vi.fn(),
    };

    const store = renderWith(entry);
    // Let this test's own tree finish mounting/registering with Norigin BEFORE calling
    // setFocus — reusing the same static focusKey string as an earlier test in this file needs
    // the previous instance's unregister to have actually landed first, or setFocus can target
    // a stale registry entry with no live onFocus callback attached.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument());
    setFocus(HOME_HERO_PRIMARY_FOCUS_KEY);
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('Open'));

    resolveInstalled(true);
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('Play'));
  });
});
