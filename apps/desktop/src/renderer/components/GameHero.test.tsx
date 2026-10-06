import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GameHero, heroArtKind } from './GameHero';

describe('heroArtKind', () => {
  it('prefers hero-wide, then background, then capsule-wide', () => {
    expect(heroArtKind({ 'hero-wide': { url: 'h' }, background: { url: 'b' }, 'capsule-wide': { url: 'c' } })).toBe('hero-wide');
    expect(heroArtKind({ background: { url: 'b' }, 'capsule-wide': { url: 'c' } })).toBe('background');
    expect(heroArtKind({ 'capsule-wide': { url: 'c' } })).toBe('capsule-wide');
  });

  // A ref has not been fetched yet, so it has nothing to paint. Letting it win would leave the
  // band on the generated fallback while hiding the real portrait cover beside the title.
  it('treats ref-only and cover-only art as no wide art', () => {
    expect(heroArtKind({ 'hero-wide': { ref: 'sgdb:1' } })).toBeUndefined();
    expect(heroArtKind({ 'cover-2:3': { url: 'p' } })).toBeUndefined();
  });
});

describe('GameHero', () => {
  it('paints the wide art as the band and does not repeat the cover', () => {
    render(<GameHero name="Elden Ring" art={{ 'hero-wide': { url: 'https://cdn/hero.jpg' }, 'cover-2:3': { url: 'https://cdn/cover.jpg' } }} />);
    const srcs = screen.getAllByRole('presentation').map((img) => img.getAttribute('src'));
    expect(srcs).toEqual(['https://cdn/hero.jpg']);
    expect(screen.getByRole('heading', { level: 1, name: 'Elden Ring' })).toBeInTheDocument();
  });

  // Without wide art the band is generated, so the only real art the user has is the
  // portrait cover. It must still show.
  it('keeps a real portrait cover beside the title when there is no wide art', () => {
    render(<GameHero name="Hades II" art={{ 'cover-2:3': { url: 'https://cdn/cover.jpg' } }} />);
    const srcs = screen.getAllByRole('presentation').map((img) => img.getAttribute('src'));
    expect(srcs).toEqual(['https://cdn/cover.jpg']);
  });

  it('renders a generated band with no art at all', () => {
    render(<GameHero name="Deep Rock Galactic" art={{}} />);
    expect(screen.queryByRole('presentation')).toBeNull();
    expect(screen.getByText('DR')).toBeInTheDocument();
  });
});
