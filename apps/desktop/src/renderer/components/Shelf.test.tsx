import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Shelf } from './Shelf';
init({ debug: false });

const entries = [
  { id: 'a', name: 'Alpha', url: 'x', category: 'E', art: { 'cover-2:3': { url: 'c' } } },
  { id: 'b', name: 'Beta', url: 'x', category: 'E', art: { 'cover-2:3': { url: 'c' } } },
];

describe('Shelf', () => {
  it('renders its title, a data-shelf-track, and a tile per entry', () => {
    const { container } = render(
      <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(screen.getByText('Recent')).toBeInTheDocument();
    expect(container.querySelector('[data-shelf-track]')).toBeTruthy();
    expect(container.querySelectorAll('[data-focusable="true"]').length).toBe(2);
  });
  it('renders nothing when empty', () => {
    const { container } = render(
      <Shelf title="Recent" entries={[]} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(container.querySelector('[data-shelf-track]')).toBeFalsy();
  });
});
