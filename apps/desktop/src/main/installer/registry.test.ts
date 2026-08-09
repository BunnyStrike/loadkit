import { describe, expect, it } from 'vitest';
import { getRunner, RUNNERS } from './registry';

describe('runner registry', () => {
  it('resolves a known runner', () => {
    expect(getRunner('flatpak')).toBeDefined();
  });

  it('returns undefined for an unknown runner rather than throwing', () => {
    // The dispatcher decides what an unknown runner MEANS; the registry only reports
    // whether it knows one. Throwing here would force every caller into a try/catch.
    expect(getRunner('nonsense')).toBeUndefined();
  });

  it('declares platforms as data on every registered runner', () => {
    // `platforms` is what lets the renderer decide whether to show a button at all,
    // BEFORE anything is attempted. A runner without it silently breaks that.
    for (const [name, runner] of Object.entries(RUNNERS)) {
      expect(runner.platforms.length, `runner "${name}" declares no platforms`).toBeGreaterThan(0);
    }
  });

  it('never registers a runner for a platform it cannot serve', () => {
    // brew does not exist yet — Task 4 creates it and adds its own assertion here.
    // Asserting it now would commit a red suite.
    expect(getRunner('flatpak')?.platforms).toEqual(['linux']);
    expect(getRunner('appimage')?.platforms).toEqual(['linux']);
    expect(getRunner('winget')?.platforms).toEqual(['win32']);
  });

  it('registers brew for darwin only', () => {
    // Task 4's own assertion — brew is macOS-only, the only platform this runner can
    // actually be exercised on (it's the dev machine).
    expect(getRunner('brew')?.platforms).toEqual(['darwin']);
  });
});
