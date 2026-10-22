import { describe, it, expect } from 'vitest';
import type { GameLibraryEntry, GameStatus } from '@shared/types';
import { tileStatus } from './tileStatus';

const inst = { installed: { appId: 'a', name: 'A', installDir: '/g', store: 'steam' }, game: null, applicableRecipes: [] } as unknown as GameLibraryEntry;
const notInst = { installed: null, owned: { appId: 'a', name: 'A', store: 'steam' }, game: null, applicableRecipes: [] } as unknown as GameLibraryEntry;
const s = (o: Partial<GameStatus> = {}): GameStatus => ({ needsRepair: false, updateReady: false, unappliedFixes: 0, unappliedFixIds: [], ...o });

describe('tileStatus', () => {
  it('says Waiting to start for a queued install', () => {
    expect(tileStatus(inst, s({ installing: { percent: 0, queued: true } }))).toEqual({ tone: 'info', label: 'Waiting to start' });
  });
  it('installing outranks everything', () => {
    expect(tileStatus(inst, s({ installing: { percent: 42 }, needsRepair: true, updateReady: true, unappliedFixes: 3 })))
      .toEqual({ tone: 'info', label: 'Installing 42%' });
  });
  it('needs repair outranks update, fixes and installed', () => {
    expect(tileStatus(inst, s({ needsRepair: true, updateReady: true, unappliedFixes: 3 }))).toEqual({ tone: 'danger', label: 'Needs repair' });
  });
  it('update ready outranks fixes', () => {
    expect(tileStatus(inst, s({ updateReady: true, unappliedFixes: 3 }))).toEqual({ tone: 'warn', label: 'Update ready' });
  });
  it('fixes are pluralised', () => {
    expect(tileStatus(inst, s({ unappliedFixes: 1 }))).toEqual({ tone: 'accent', label: '1 fix' });
    expect(tileStatus(inst, s({ unappliedFixes: 3 }))).toEqual({ tone: 'accent', label: '3 fixes' });
  });
  it('installed with no status is Installed', () => {
    expect(tileStatus(inst, undefined)).toEqual({ tone: 'success', label: 'Installed' });
    expect(tileStatus(inst, s())).toEqual({ tone: 'success', label: 'Installed' });
  });
  it('not installed is neutral, but fixes outrank it', () => {
    expect(tileStatus(notInst, undefined)).toEqual({ tone: 'neutral', label: 'Not installed' });
    expect(tileStatus(notInst, s({ unappliedFixes: 2 }))).toEqual({ tone: 'accent', label: '2 fixes' });
  });
});
