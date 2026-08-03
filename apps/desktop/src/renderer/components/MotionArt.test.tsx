import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionArt } from './MotionArt';

const withMotion = { 'hero-wide': { url: 'https://cdn/h.jpg', motionUrl: 'https://cdn/h.webm' } };

// Pins MotionArt's LOW_BATTERY_THRESHOLD (0.2 / 20%, see MotionArt.tsx) from the test side too:
// anyone changing the implementation's threshold has to notice this number stops matching and
// update both, rather than the number living only in the component.
const LOW_BATTERY_THRESHOLD = 0.2;

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

afterEach(() => {
  localStorage.clear();
  delete (navigator as any).getBattery;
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

  it('does not play when the Settings "Animated artwork" toggle is off', async () => {
    // Drives the real motionEnabledAtom (atomWithStorage('loadkit:motion-enabled', ...)) through
    // its actual persistence key — this is the same atom Settings.tsx flips, not a stand-in.
    localStorage.setItem('loadkit:motion-enabled', 'false');
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    await waitFor(() => expect(screen.queryByTestId('motion')).toBeNull());
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://cdn/h.jpg');
  });

  it('does not play when the battery is below the low-battery threshold and not charging', async () => {
    (navigator as any).getBattery = vi.fn().mockResolvedValue({
      level: LOW_BATTERY_THRESHOLD - 0.1,
      charging: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    await waitFor(() => expect(screen.queryByTestId('motion')).toBeNull());
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://cdn/h.jpg');
  });

  it('plays when the battery is below the threshold but charging', async () => {
    (navigator as any).getBattery = vi.fn().mockResolvedValue({
      level: LOW_BATTERY_THRESHOLD - 0.1,
      charging: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    await waitFor(() => expect(screen.getByTestId('motion')).toBeInTheDocument());
  });

  it('stays permissive (plays) when getBattery rejects', async () => {
    (navigator as any).getBattery = vi.fn().mockRejectedValue(new Error('unsupported'));
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    // No transition to wait for here — the point is it never flips to disabled — so give any
    // pending microtask a turn, then assert the video is still there.
    await Promise.resolve();
    expect(screen.getByTestId('motion')).toBeInTheDocument();
  });
});
