import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { ReactNode } from 'react';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import { modalityAtom } from '../input/inputMode';
import { useFocusScroll } from './useFocusScroll';

afterEach(() => vi.unstubAllGlobals());
function setup(mode: 'mouse' | 'keyboard' | 'gamepad') {
  let frame: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const store = createStore(); store.set(modalityAtom, mode);
  const viewport = document.createElement('main'); viewport.dataset.scrollViewport = '';
  const node = document.createElement('button'); viewport.append(node);
  viewport.scrollTo = vi.fn();
  const { result, unmount } = renderHook(() => useFocusScroll(), {
    wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
  });
  return { store, viewport, focus: () => result.current({ node, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 } satisfies FocusableComponentLayout), flush: () => frame(0), unmount };
}
describe('controller-only focus scrolling', () => {
  it.each(['mouse', 'keyboard'] as const)('does not center the viewport during %s use', (mode) => {
    const t = setup(mode); t.focus(); t.flush();
    expect(t.viewport.scrollTo).not.toHaveBeenCalled(); t.unmount();
  });
  it('centers for a controller', () => {
    const t = setup('gamepad'); t.focus(); t.flush();
    expect(t.viewport.scrollTo).toHaveBeenCalled(); t.unmount();
  });
  it('discards queued centering when the mouse takes over before the frame', () => {
    const t = setup('gamepad'); t.focus(); t.store.set(modalityAtom, 'mouse'); t.flush();
    expect(t.viewport.scrollTo).not.toHaveBeenCalled(); t.unmount();
  });
});
