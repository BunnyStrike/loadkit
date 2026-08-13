import { describe, expect, it } from 'vitest';
import type { FlagSpec } from '../../shared/flags';
import { FLAGS } from '../../shared/flags';
import { resolveFlags } from './resolve';

// Local fixture covering all three stages, so this suite never depends on what the real
// registry happens to contain today.
const SPECS = [
  { name: 'alwaysOn', stage: 'stable', summary: 'shipped' },
  { name: 'testers', stage: 'beta', summary: 'beta only' },
  { name: 'halfBuilt', stage: 'internal', summary: 'developer only' },
] as const satisfies readonly FlagSpec[];

const off = { betaOptIn: false, internalUnlocked: false };

describe('resolveFlags', () => {
  it('enables a stable flag regardless of context', () => {
    expect(resolveFlags(SPECS, off).alwaysOn).toBe(true);
    expect(resolveFlags(SPECS, { betaOptIn: true, internalUnlocked: true }).alwaysOn).toBe(true);
  });

  it('enables a beta flag only when the user opted in', () => {
    expect(resolveFlags(SPECS, off).testers).toBe(false);
    expect(resolveFlags(SPECS, { ...off, betaOptIn: true }).testers).toBe(true);
  });

  it('enables an internal flag only when the env unlock is set', () => {
    expect(resolveFlags(SPECS, off).halfBuilt).toBe(false);
    expect(resolveFlags(SPECS, { ...off, internalUnlocked: true }).halfBuilt).toBe(true);
  });

  // THE invariant this whole design exists for: a tester who joins beta must never be shown
  // half-built work. If this ever passes with betaOptIn alone, the third stage bought nothing.
  it('keeps an internal flag OFF when only beta is opted into', () => {
    expect(resolveFlags(SPECS, { betaOptIn: true, internalUnlocked: false }).halfBuilt).toBe(false);
  });

  // And the converse: unlocking internal must not leak beta features to a developer who did
  // not opt in, or "what does a beta user see" stops being answerable from one bit.
  it('keeps a beta flag OFF when only internal is unlocked', () => {
    expect(resolveFlags(SPECS, { betaOptIn: false, internalUnlocked: true }).testers).toBe(false);
  });

  // Fail CLOSED on a stage this resolver has never heard of. The cast stands in for a fourth
  // stage added later: with a bare `else` it would have inherited internalUnlocked and shipped
  // to anyone running with the env unlock set.
  it('keeps an unrecognised stage OFF even with everything unlocked', () => {
    const future = [
      { name: 'notYetAStage', stage: 'experimental', summary: 'a stage added later' },
    ] as unknown as readonly FlagSpec[];
    expect(resolveFlags(future, { betaOptIn: true, internalUnlocked: true }).notYetAStage).toBe(false);
  });

  it('returns exactly the declared names and nothing else', () => {
    expect(Object.keys(resolveFlags(SPECS, off)).sort()).toEqual(['alwaysOn', 'halfBuilt', 'testers']);
  });

  it('resolves the real registry without throwing', () => {
    expect(typeof resolveFlags(FLAGS, off).minecraftTiles).toBe('boolean');
  });
});
