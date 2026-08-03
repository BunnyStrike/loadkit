import { describe, it, expect } from 'vitest';
import { preflight } from './preflight';
import type { PreflightContext, PreflightReason } from './preflight';
import type { BenchmarkTarget } from '../../shared/bench-types';

function makeTarget(overrides: Partial<BenchmarkTarget> = {}): BenchmarkTarget {
  return {
    id: 'target-1',
    gameSlug: 'dead-space-2023',
    steamAppId: '1693980',
    rigbenchRecipeId: 'recipe-1',
    recipeBody: '# recipe',
    appliesTo: ['steam-machine'],
    requiresSession: 'game',
    verifiedBuildId: '17849321',
    buildMismatchPolicy: 'refuse',
    ...overrides,
  };
}

const targetRequiringGameModeOnSteamMachine = makeTarget();

const base: PreflightContext = {
  os: 'linux',
  deviceClass: 'steam-machine',
  session: 'game',
  installedBuildId: '17849321',
};

describe('preflight', () => {
  it.each<[Partial<PreflightContext>, PreflightReason]>([
    [{ os: 'macos' }, 'unsupported-os'],
    [{ deviceClass: 'steamdeck-lcd' }, 'device-class'], // target applies to steam-machine only
    [{ session: 'desktop' }, 'session-mode'], // target requires game
    [{ installedBuildId: '999' }, 'build-mismatch'],
    [{ installedBuildId: null }, 'build-unknown'], // refuse policy => fail closed
  ])('rejects with %s', (override, reason) => {
    const ctx: PreflightContext = { ...base, ...override };
    const r = preflight(targetRequiringGameModeOnSteamMachine, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe(reason);
    // The whole point of a reason code over a boolean: there is always a human-readable detail
    // for the UI to build its actionable sentence from, never a bare failure.
    expect(r.ok === false && r.detail.length > 0).toBe(true);
  });

  it('passes when everything matches', () => {
    const r = preflight(targetRequiringGameModeOnSteamMachine, base);
    expect(r).toEqual({ ok: true, unverified: false });
  });

  it('warn policy passes on an unknown build but marks it unverified', () => {
    const target = makeTarget({ buildMismatchPolicy: 'warn' });
    const r = preflight(target, { ...base, installedBuildId: null });
    expect(r).toEqual({ ok: true, unverified: true });
  });

  it('warn policy passes on a known-but-different build and still marks it unverified', () => {
    const target = makeTarget({ buildMismatchPolicy: 'warn' });
    const r = preflight(target, { ...base, installedBuildId: '999' });
    expect(r).toEqual({ ok: true, unverified: true });
  });

  it('requiresSession "any" ignores session mode', () => {
    const target = makeTarget({ requiresSession: 'any' });
    const r = preflight(target, { ...base, session: 'desktop' });
    expect(r).toEqual({ ok: true, unverified: false });
  });

  it('a target with no verifiedBuildId skips build verification entirely', () => {
    const target = makeTarget({ verifiedBuildId: undefined });
    const r = preflight(target, { ...base, installedBuildId: null });
    expect(r).toEqual({ ok: true, unverified: false });
  });

  it('session-mode detail says which mode to switch to when a desktop-only target is run in Game Mode', () => {
    const target = makeTarget({ requiresSession: 'desktop' });
    const r = preflight(target, { ...base, session: 'game' });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.detail).toContain('Desktop Mode');
  });

  it('rejects with runner-unavailable when the runner could not be downloaded/verified', () => {
    const r = preflight(targetRequiringGameModeOnSteamMachine, { ...base, runnerAvailable: false });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe('runner-unavailable');
  });

  it('rejects with doctor-failed when rigbench doctor reports a failing check', () => {
    const r = preflight(targetRequiringGameModeOnSteamMachine, { ...base, doctorOk: false });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe('doctor-failed');
  });

  it('checks build/session/device-class before runner and doctor', () => {
    // device-class mismatch should win even if runner/doctor also look unavailable — earlier,
    // cheaper checks short-circuit later, I/O-derived ones.
    const r = preflight(targetRequiringGameModeOnSteamMachine, {
      ...base,
      deviceClass: 'steamdeck-lcd',
      runnerAvailable: false,
      doctorOk: false,
    });
    expect(r.ok === false && r.reason).toBe('device-class');
  });
});
