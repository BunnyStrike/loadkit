import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { FeaturedHero } from './FeaturedHero';

const entry = { id: 'hades', name: 'Hades', url: 'x', category: 'Action', subCategory: 'Roguelike',
  art: { 'cover-2:3': { url: 'c' } } };

function renderWith(value: typeof entry | null) {
  const store = createStore();
  store.set(focusedEntryAtom, value);
  return render(<Provider store={store}><FeaturedHero onOpen={() => {}} favoriteIds={[]} /></Provider>);
}

describe('FeaturedHero', () => {
  it('reflects the focused entry name and category', () => {
    renderWith(entry);
    expect(screen.getByText('Hades')).toBeInTheDocument();
    expect(screen.getByText(/Action/)).toBeInTheDocument();
  });
  it('always renders the data-hero inset marker, even with no focus', () => {
    const { container } = renderWith(null);
    expect(container.querySelector('[data-hero]')).toBeTruthy();
  });
});
