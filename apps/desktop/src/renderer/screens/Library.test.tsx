import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Library } from './Library';

init({ debug: false });
const entries = [
  { id: 'netflix', name: 'Netflix', url: 'x', coverUrl: 'c', category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', coverUrl: 'c', category: 'E' },
];

describe('Library', () => {
  it('renders all entries by default', () => {
    render(<Library entries={entries} onOpen={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByText('Spotify')).toBeTruthy();
  });
  it('filters by the search query', () => {
    render(<Library entries={entries} onOpen={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'net' } });
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.queryByText('Spotify')).toBeNull();
  });
  it('opens an entry on select', () => {
    const onOpen = vi.fn();
    render(<Library entries={entries} onOpen={onOpen} />);
    screen.getByText('Netflix').closest('button')!.click();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });
  it('renders a My Library section for favorited entries', () => {
    const entries = [
      { id: 'netflix', name: 'Netflix', url: '', coverUrl: '', category: 'Entertainment' },
      { id: 'spotify', name: 'Spotify', url: '', coverUrl: '', category: 'Music' },
    ];
    render(<Library entries={entries} loading={false} onOpen={() => {}} favorites={['spotify']} />);
    const section = screen.getByTestId('my-library');
    expect(section.textContent).toContain('Spotify');
    expect(section.textContent).not.toContain('Netflix');
  });
});
