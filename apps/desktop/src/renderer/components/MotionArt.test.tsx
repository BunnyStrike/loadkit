import { act, render, screen, waitFor } from '@testing-library/react';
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
    // The desired end state (video present) is identical to the initial default state
    // (ok=true before getBattery() resolves), so simply asserting presence can pass by
    // accident before the mocked promise ever settles. `addEventListener` is only called
    // inside the `.then()` handler, AFTER `update()` has run — so waiting for it proves the
    // real charging-exemption branch actually executed, not that we asserted too early.
    const battery = {
      level: LOW_BATTERY_THRESHOLD - 0.1,
      charging: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (navigator as any).getBattery = vi.fn().mockResolvedValue(battery);
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    await waitFor(() => expect(battery.addEventListener).toHaveBeenCalled());
    expect(screen.getByTestId('motion')).toBeInTheDocument();
  });

  it('stays permissive (plays) when getBattery rejects', async () => {
    // Same "end state equals initial state" trap as above, but the reject path has no
    // observable side effect to wait on (the .catch() body is a deliberate no-op) — so instead
    // we flush the entire microtask queue via a macrotask boundary (setTimeout 0 always runs
    // after every currently-queued microtask, however many .then()/.catch() hops are chained)
    // before asserting. A single `await Promise.resolve()` is NOT enough here: it only
    // advances one microtask tick, and this rejection passes through two chained handlers
    // (`.then(onFulfilled).catch(onRejected)`) before `useBatteryOk` would (incorrectly) call
    // setOk — verified by mutation, see task-9-report.md.
    (navigator as any).getBattery = vi.fn().mockRejectedValue(new Error('unsupported'));
    render(<MotionArt name="Doom" kind="hero-wide" art={withMotion} active />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('motion')).toBeInTheDocument();
  });
});
