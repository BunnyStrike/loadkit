import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { ReactNode } from 'react';
import type { NavIntent } from '@shared/types';
import { modalityAtom } from './inputMode';

// The poller is replaced so a test can hand useInput a press as if Chromium's Gamepad API had read it.
const poller = vi.hoisted(() => ({ emit: undefined as ((i: NavIntent) => void) | undefined }));
vi.mock('./GamepadPoller', () => ({
  GamepadPoller: class {
    subscribe(cb: (i: NavIntent) => void) { poller.emit = cb; return () => { poller.emit = undefined; }; }
    start() {}
    stop() {}
  },
}));
const { useInput } = await import('./useInput');

const wrap = (store: ReturnType<typeof createStore>) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };
const setLoadkit = (gamepadHeld: () => Promise<boolean>) => {
  (window as unknown as { loadkit: unknown }).loadkit = { onGamepadIntent: () => () => {}, gamepadHeld };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { delete (window as unknown as { loadkit?: unknown }).loadkit; });

// Measured on the Steam Machine (2026-10-27): with They Hunger in front, Chromium kept reporting the pad to
// Loadkit's visible, unfocused page (21 changes while document.hasFocus() was false), so the d-pad moved
// Loadkit's hidden selection though the evdev path was already held.
describe('useInput — presses Chromium reads while a game owns the controller', () => {
  it('drops a press while the main process says the controller is the game\'s', async () => {
    const gamepadHeld = vi.fn(async () => true);
    setLoadkit(gamepadHeld);
    const store = createStore();
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(store) });
    poller.emit!('down');
    await flush();
    expect(gamepadHeld).toHaveBeenCalled();
    expect(store.get(modalityAtom)).not.toBe('gamepad');
    unmount();
  });

  it('acts on the press once the controller is Loadkit\'s, and when the check fails', async () => {
    let answer: () => Promise<boolean> = async () => false;
    setLoadkit(() => answer());
    const store = createStore();
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(store) });
    poller.emit!('down');
    await flush();
    expect(store.get(modalityAtom)).toBe('gamepad');
    store.set(modalityAtom, 'mouse');
    answer = () => Promise.reject(new Error('main is gone'));
    poller.emit!('up'); // not 'down' again: useInput folds a repeat within 40 ms into one press
    await flush();
    expect(store.get(modalityAtom)).toBe('gamepad');
    unmount();
  });
});
