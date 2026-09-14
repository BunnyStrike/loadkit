import { describe, it, expect } from 'vitest';
import { matchShortcut } from './shortcuts';

const base = { key: 'f', ctrlKey: false, metaKey: false, isTrusted: true, targetIsTextInput: false };

describe('matchShortcut', () => {
  it('Ctrl+F focuses search', () => {
    expect(matchShortcut({ ...base, key: 'f', ctrlKey: true })).toEqual({ kind: 'focus-search' });
  });

  it('Cmd+F (metaKey) focuses search', () => {
    expect(matchShortcut({ ...base, key: 'f', metaKey: true })).toEqual({ kind: 'focus-search' });
  });

  it('a plain letter with no modifier does nothing', () => {
    expect(matchShortcut({ ...base, key: 'f' })).toBeNull();
  });

  it('Ctrl+F still focuses search even while typing in a text input — the search hotkey is allowed from anywhere', () => {
    expect(matchShortcut({ ...base, key: 'f', ctrlKey: true, targetIsTextInput: true })).toEqual({
      kind: 'focus-search',
    });
  });

  it('a plain letter while typing in a text input does nothing (would corrupt the field)', () => {
    expect(matchShortcut({ ...base, key: 'f', targetIsTextInput: true })).toBeNull();
  });

  it('ignores a synthetic (non-trusted) keydown — couch-safe gate against gamepad-dispatched keys', () => {
    expect(matchShortcut({ ...base, key: 'f', ctrlKey: true, isTrusted: false })).toBeNull();
  });

  it('Escape does nothing — the existing App.tsx effect owns Escape', () => {
    expect(matchShortcut({ ...base, key: 'Escape' })).toBeNull();
  });

  it('Ctrl+Escape does nothing either', () => {
    expect(matchShortcut({ ...base, key: 'Escape', ctrlKey: true })).toBeNull();
  });
});
