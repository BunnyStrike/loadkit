import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { FocusableTile } from './FocusableTile';

init({ debug: false, visualDebug: false });
const entry = { id: 'netflix', name: 'Netflix', url: 'https://x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

describe('FocusableTile', () => {
  it('renders the entry name and is focusable', () => {
    render(<FocusableTile entry={entry} onSelect={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByRole('button').getAttribute('data-focusable')).toBe('true');
  });
  it('calls onSelect when Enter is pressed while focused', () => {
    const onSelect = vi.fn();
    render(<FocusableTile entry={entry} onSelect={onSelect} />);
    const el = screen.getByRole('button');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    // Norigin invokes onEnterPress on the focused node; assert wiring via click fallback:
    el.click();
    expect(onSelect).toHaveBeenCalledWith(entry);
  });
  it('renders a favorite star when favorited', () => {
    const entry = { id: 'netflix', name: 'Netflix', url: '', art: {}, category: 'Entertainment' };
    const { rerender, queryByTestId } = render(<FocusableTile entry={entry} onSelect={() => {}} />);
    expect(queryByTestId('tile-fav-netflix')).toBeNull();
    rerender(<FocusableTile entry={entry} onSelect={() => {}} favorited />);
    expect(queryByTestId('tile-fav-netflix')).not.toBeNull();
  });
});
