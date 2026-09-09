import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import { createElement, type ReactNode } from 'react';
import { modalityAtom } from '../input/inputMode';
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

  // THE BUG this gate exists for, reported on a Steam Machine: pressing D-pad DOWN moved the
  // selector down and it immediately sprang back up, so you could barely walk down the page.
  //
  // `mouseenter` does NOT require the pointer to move — it fires whenever the boundary between
  // pointer and element is crossed, INCLUDING when the element slides under a stationary
  // cursor. So every D-pad press scrolled a fresh tile under the parked pointer, that tile's
  // mouseenter stole Norigin's focus straight back, and useFocusScroll dutifully scrolled to
  // re-centre it. (useHoverFocus's own doc comment used to claim this could not happen.)
  //
  // A real hover is always preceded by a real mousemove, which sets modality to 'mouse'. A tile
  // sliding under a parked cursor is not. That is the discriminator.
  it('ignores the hover while a gamepad is driving — a tile scrolling under a parked cursor must not steal focus', () => {
    renderWithModality('gamepad', 'tile-42').result.current();
    expect(setFocus).not.toHaveBeenCalled();
  });

  it('ignores the hover while a keyboard is driving, for the same reason', () => {
    renderWithModality('keyboard', 'tile-42').result.current();
    expect(setFocus).not.toHaveBeenCalled();
  });

  it('still focuses on hover once the mouse is what is actually driving', () => {
    renderWithModality('mouse', 'tile-42').result.current();
    expect(setFocus).toHaveBeenCalledWith('tile-42');
  });
});

function renderWithModality(modality: 'mouse' | 'gamepad' | 'keyboard', focusKey: string) {
  const store = createStore();
  store.set(modalityAtom, modality);
  return renderHook(() => useHoverFocus(focusKey), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(Provider, { store }, children),
  });
}
