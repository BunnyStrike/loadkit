import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { ReactNode } from 'react';
import { useInput } from './useInput';
import { modalityAtom, sawNonGamepadInputAtom } from './inputMode';

const wrap = (store: ReturnType<typeof createStore>) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };

// jsdom doesn't implement the Gamepad API at all — unlike GamepadPoller's own tests, useInput()
// constructs its GamepadPoller with no injected `getGamepads` (there's nowhere to inject one from
// a real caller), so it falls through to the real `navigator.getGamepads()` on `start()`. Stub it
// to "no pads" so the hook mounts the same way it would in a browser where nothing is plugged in —
// this suite is about the mouse/keyboard listeners, not gamepad discovery.
beforeEach(() => {
  Object.defineProperty(navigator, 'getGamepads', {
    value: vi.fn(() => []),
    configurable: true,
    writable: true,
  });
});

// `isTrusted` is a WebIDL "Unforgeable" attribute: real browsers (and jsdom, faithfully) force it
// to `false` on ANY event that reaches a listener via `dispatchEvent()`, with no override
// possible — that's the entire point of the flag (it exists so script can't impersonate real
// hardware input), so there is no way to make `window.dispatchEvent(...)` deliver a trusted
// keydown, in jsdom or in a real browser. To exercise the `isTrusted` branch in useInput.ts's
// `onKey` handler, this spies on `addEventListener` to capture the actual listener function
// registered for 'keydown', then calls it directly with a plain object literal — bypassing
// `dispatchEvent`'s Event machinery entirely, the same way `shortcuts.test.ts` tests
// `matchShortcut`'s `isTrusted` branch against a plain object rather than a real KeyboardEvent.
function renderUseInput() {
  const store = createStore();
  const addSpy = vi.spyOn(window, 'addEventListener');
  const hook = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(store) });
  const keydownHandler = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1] as
    | ((e: { isTrusted: boolean; key: string }) => void)
    | undefined;
  addSpy.mockRestore();
  return { store, keydownHandler, ...hook };
}

describe('useInput — sawNonGamepadInputAtom sourcing', () => {
  it('starts false — nothing has been observed yet', () => {
    const { store, unmount } = renderUseInput();
    expect(store.get(sawNonGamepadInputAtom)).toBe(false);
    unmount();
  });

  it('flips true on a real (isTrusted) keydown — the "renderer saw a keydown" discriminator for desktopLayout', () => {
    const { store, keydownHandler, unmount } = renderUseInput();
    expect(keydownHandler).toBeTypeOf('function');
    keydownHandler!({ isTrusted: true, key: 'a' });
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
    unmount();
  });

  it('flips true on a real mousemove alone — the "renderer saw only a mousemove" discriminator for desktopLayout', () => {
    const { store, unmount } = renderUseInput();
    window.dispatchEvent(new MouseEvent('mousemove'));
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
    // Confirms this case is genuinely "ONLY a mousemove" — modality also flips to 'mouse' via the
    // same event, not to 'keyboard'/'gamepad', so the two atoms stay consistent with each other.
    expect(store.get(modalityAtom)).toBe('mouse');
    unmount();
  });

  it('flips true on a real mousedown (no preceding mousemove)', () => {
    const { store, unmount } = renderUseInput();
    store.set(modalityAtom, 'gamepad');
    window.dispatchEvent(new MouseEvent('mousedown'));
    expect(store.get(modalityAtom)).toBe('mouse');
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
    unmount();
  });

  it('flips true on a real wheel event', () => {
    const { store, unmount } = renderUseInput();
    store.set(modalityAtom, 'gamepad');
    window.dispatchEvent(new WheelEvent('wheel'));
    expect(store.get(modalityAtom)).toBe('mouse');
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
    unmount();
  });

  it('does NOT flip on a SYNTHETIC keydown (isTrusted: false) — InputBridge dispatches these for gamepad-driven navigation, and a gamepad-only session must never look like it saw non-gamepad input', () => {
    const { store, keydownHandler, unmount } = renderUseInput();
    // Mirrors InputBridge.handleIntent's `dispatchEvent(new KeyboardEvent(...))`, which carries
    // no `isTrusted` override either — real script-dispatched events are always untrusted.
    keydownHandler!({ isTrusted: false, key: 'ArrowUp' });
    expect(store.get(sawNonGamepadInputAtom)).toBe(false);
    unmount();
  });

  it('ignores a parked-pointer move when controller input has taken over', () => {
    const { store, unmount } = renderUseInput();
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 40, clientY: 50 }));
    store.set(modalityAtom, 'gamepad');
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 40, clientY: 50 }));
    expect(store.get(modalityAtom)).toBe('gamepad');
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 41, clientY: 50 }));
    expect(store.get(modalityAtom)).toBe('mouse');
    unmount();
  });

  it('is sticky — stays true after the triggering listener is torn down on unmount', () => {
    const { store, keydownHandler, unmount } = renderUseInput();
    keydownHandler!({ isTrusted: true, key: 'a' });
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
    unmount();
    expect(store.get(sawNonGamepadInputAtom)).toBe(true);
  });
});

describe('useInput — bumpers reach onTab', () => {
  // The 0.1.22 nav trail on a Steam Machine showed `tabNext` presses arriving and doing nothing:
  // both sources decoded the bumpers and InputBridge had an `onTab` hook, but no subscriber.
  it('forwards an evdev-delivered tabNext/tabPrev to onTab as +1/-1', () => {
    let emit: ((i: import('@shared/types').NavIntent) => void) | undefined;
    (window as unknown as { loadkit: unknown }).loadkit = {
      onGamepadIntent: (cb: (i: import('@shared/types').NavIntent) => void) => { emit = cb; return () => {}; },
      getGamepadReaderStats: () => Promise.resolve({ devices: 0, eventsRead: 0, intentsEmitted: 0 }),
    };
    const onTab = vi.fn();
    const store = createStore();
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn(), onTab), { wrapper: wrap(store) });
    emit!('tabNext');
    emit!('tabPrev');
    expect(onTab.mock.calls).toEqual([[1], [-1]]);
    unmount();
    delete (window as unknown as { loadkit?: unknown }).loadkit;
  });
});


describe('useInput — keyboard [ and ] are the bumpers', () => {
  it('sends ] as +1 and [ as -1 through onTab, ignoring untrusted presses and text fields', () => {
    const onTab = vi.fn();
    const store = createStore();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn(), onTab), { wrapper: wrap(store) });
    const keydown = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1] as (e: unknown) => void;
    keydown({ isTrusted: true, key: ']' });
    keydown({ isTrusted: true, key: '[' });
    keydown({ isTrusted: false, key: ']' });
    keydown({ isTrusted: true, key: ']', target: document.createElement('input') });
    expect(onTab.mock.calls).toEqual([[1], [-1]]);
    unmount();
  });

  it('does not switch tabs while a dialog or menu is open', () => {
    const onTab = vi.fn();
    const store = createStore();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn(), onTab), { wrapper: wrap(store) });
    const keydown = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1] as (e: unknown) => void;
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    keydown({ isTrusted: true, key: ']' });
    keydown({ isTrusted: true, key: '[' });
    expect(onTab).not.toHaveBeenCalled();
    dialog.remove();
    keydown({ isTrusted: true, key: ']' });
    expect(onTab.mock.calls).toEqual([[1]]);
    unmount();
  });
});
