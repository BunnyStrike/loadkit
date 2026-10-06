import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CoverArt } from './CoverArt';

describe('CoverArt', () => {
  it('renders the requested kind', () => {
    render(<CoverArt name="Netflix" kind="cover-2:3" art={{ 'cover-2:3': { url: 'https://cdn/n.png' } }} />);
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://cdn/n.png');
  });

  it('falls back to the initials tile when that kind is absent', () => {
    render(<CoverArt name="Weird Atlas" kind="cover-2:3" art={{ 'hero-wide': { url: 'https://cdn/h.jpg' } }} />);
    expect(screen.queryByRole('presentation')).toBeNull();
    expect(screen.getByText('WA')).toBeInTheDocument();
  });

  // A ref means "the client fetches this itself" — until Task 8 resolves it there is no URL
  // to put in a src, and rendering an empty src would fire a spurious error.
  it('does not render an <img> for a ref-only asset', () => {
    render(<CoverArt name="Doom" kind="cover-2:3" art={{ 'cover-2:3': { ref: 'sgdb:1' } }} />);
    expect(screen.queryByRole('presentation')).toBeNull();
  });

  // The seed catalog ships no cover art, so this monogram is what a user actually SEES. A
  // single-word title yielded ONE letter -- a row reading "C" "D" "H" "N" "P" "S" "T" reads as
  // broken rendering rather than a deliberate fallback.
  it('uses two letters of a single-word title', () => {
    render(<CoverArt name="Crunchyroll" kind="cover-2:3" art={{}} />);
    expect(screen.getByText('CR')).toBeInTheDocument();
  });

  it('still uses one letter per word for multi-word titles', () => {
    render(<CoverArt name="Amazon Luna" kind="cover-2:3" art={{}} />);
    expect(screen.getByText('AL')).toBeInTheDocument();
  });

  it('does not invent a second letter for a one-character title', () => {
    render(<CoverArt name="Z" kind="cover-2:3" art={{}} />);
    expect(screen.getByText('Z')).toBeInTheDocument();
  });

  // The generated cover is only useful as a way to recognise a game if a title always lands on
  // the same colour, across renders and across screens.
  it('gives a title the same generated colour every time', () => {
    const bg = (name: string) => {
      const { container, unmount } = render(<CoverArt name={name} kind="cover-2:3" art={{}} />);
      const value = (container.firstChild as HTMLElement).style.background;
      unmount();
      return value;
    };
    expect(bg('Hades II')).toBe(bg('Hades II'));
    expect(bg('Hades II')).not.toBe(bg('Balatro'));
  });

  it('falls back to ? for an empty title', () => {
    render(<CoverArt name="" kind="cover-2:3" art={{}} />);
    expect(screen.getByText('?')).toBeInTheDocument();
  });
});

it('retries artwork when a failed URL is replaced', () => {
  const { rerender } = render(<CoverArt name="Game" kind="cover-2:3" art={{ 'cover-2:3': { url: 'https://cdn/bad.jpg' } }} />);
  fireEvent.error(screen.getByRole('presentation'));
  expect(screen.queryByRole('presentation')).toBeNull();
  rerender(<CoverArt name="Game" kind="cover-2:3" art={{ 'cover-2:3': { url: 'https://cdn/good.jpg' } }} />);
  expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://cdn/good.jpg');
});
