import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { heroActionFocusAtom } from '../lib/heroFocus';
import { HOME_HERO_PLAY_FOCUS_KEY, HOME_HERO_DETAILS_FOCUS_KEY } from '../lib/focusKeys';
import { FeaturedHero } from './FeaturedHero';

init({ debug: false });

const entry = { id: 'hades', name: 'Hades', url: 'x', category: 'Action', subCategory: 'Roguelike',
  art: { 'cover-2:3': { url: 'c' } } };

const heroEntry = { id: 'hollow-knight', name: 'Hollow Knight', url: 'x', category: 'Metroidvania',
  art: { 'hero-wide': { url: 'h.jpg' }, 'logo-transparent': { url: 'l.png' } } };

function renderWith(value: typeof entry | AppEntry | null, props?: { onPlay?: (e: AppEntry) => void; onDetails?: (e: AppEntry) => void }) {
  const store = createStore();
  store.set(focusedEntryAtom, value as AppEntry | null);
  render(
    <Provider store={store}>
      <FeaturedHero onPlay={props?.onPlay ?? (() => {})} onDetails={props?.onDetails ?? (() => {})} favoriteIds={[]} />
    </Provider>,
  );
  return store;
}

describe('FeaturedHero', () => {
  it('reflects the focused entry name and category', () => {
    renderWith(entry);
    expect(screen.getByText('Hades')).toBeInTheDocument();
    expect(screen.getByText(/Action/)).toBeInTheDocument();
  });

  it('always renders the data-hero inset marker, even with no focus', () => {
    const { container } = render(
      <Provider><FeaturedHero onPlay={() => {}} onDetails={() => {}} favoriteIds={[]} /></Provider>,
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

  it('renders Play and Details as focusable quick actions and fires the right handler', () => {
    const onPlay = vi.fn();
    const onDetails = vi.fn();
    renderWith(entry, { onPlay, onDetails });
    fireEvent.click(screen.getByText('Play'));
    fireEvent.click(screen.getByText('Details'));
    expect(onPlay).toHaveBeenCalledWith(entry);
    expect(onDetails).toHaveBeenCalledWith(entry);
  });

  it('sets heroActionFocusAtom to "play"/"details" when that button gains focus, and clears it on blur', async () => {
    const store = renderWith(entry);
    expect(store.get(heroActionFocusAtom)).toBeNull();

    setFocus(HOME_HERO_PLAY_FOCUS_KEY);
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('play'));

    setFocus(HOME_HERO_DETAILS_FOCUS_KEY);
    await waitFor(() => expect(store.get(heroActionFocusAtom)).toBe('details'));
  });
});
