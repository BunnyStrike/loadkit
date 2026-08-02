import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Library } from './Library';

init({ debug: false });
const entries = [
  { id: 'netflix', name: 'Netflix', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
];

const focusedTile = () => document.querySelector('.is-focused[data-focusable="true"]');

describe('Library keyboard navigation (real Norigin focus graph)', () => {
  it('focuses a tile on mount, ArrowRight moves focus, and Enter opens the focused entry', async () => {
    const onOpen = vi.fn();
    render(<Library entries={entries} onOpen={onOpen} />);

    await waitFor(() => expect(focusedTile()).toBeTruthy());
    // The tile text includes the decorative CoverArt initials ("N") plus the name.
    expect(focusedTile()!.textContent).toContain('Netflix');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await waitFor(() => expect(focusedTile()!.textContent).toContain('Spotify'));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'spotify' }));
  });
});
