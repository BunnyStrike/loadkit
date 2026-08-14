import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useHoverFocus } from './useHoverFocus';

// setFocus mocked (same pattern as Games.test.tsx / Library.test.tsx) so this asserts the
// handler's WIRING — it calls Norigin's setFocus with the caller's own focusKey — without
// depending on a real focus tree or jsdom layout.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

beforeEach(() => { vi.mocked(setFocus).mockClear(); });

describe('useHoverFocus', () => {
  it('calls setFocus with the given focusKey when the handler fires', () => {
    const { result } = renderHook(() => useHoverFocus('tile-42'));
    result.current();
    expect(setFocus).toHaveBeenCalledWith('tile-42');
  });

  it('does not call setFocus just from rendering — only when the handler actually fires', () => {
    renderHook(() => useHoverFocus('tile-42'));
    expect(setFocus).not.toHaveBeenCalled();
  });

  it('returns a handler bound to ITS OWN focusKey — two tiles never share one', () => {
    const a = renderHook(() => useHoverFocus('tile-a'));
    const b = renderHook(() => useHoverFocus('tile-b'));
    a.result.current();
    b.result.current();
    expect(vi.mocked(setFocus).mock.calls).toEqual([['tile-a'], ['tile-b']]);
  });
});
