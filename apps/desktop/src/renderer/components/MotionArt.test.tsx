import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionArt } from './MotionArt';

const withMotion = { 'hero-wide': { url: 'https://cdn/h.jpg', motionUrl: 'https://cdn/h.webm' } };

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

describe('MotionArt', () => {
  it('plays the webm when active', () => {
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    expect(screen.getByTestId('motion').querySelector('source')).toHaveAttribute('src', 'https://cdn/h.webm');
  });

  // One decoder at a time: an unfocused tile is a still, full stop.
  it('renders the still and NO video when inactive', () => {
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active={false} />);
    expect(screen.queryByTestId('motion')).toBeNull();
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://cdn/h.jpg');
  });

  it('honours prefers-reduced-motion even when active', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    expect(screen.queryByTestId('motion')).toBeNull();
  });

  it('renders the still when there is no motion at all', () => {
    render(<MotionArt name="Doom" kind="hero-wide" art={{ 'hero-wide': { url: 'https://cdn/h.jpg' } }} active />);
    expect(screen.queryByTestId('motion')).toBeNull();
    expect(screen.getByRole('presentation')).toBeInTheDocument();
  });
});
