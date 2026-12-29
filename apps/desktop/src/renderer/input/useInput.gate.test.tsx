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
const withTestChannel = (gamepadHeld: () => Promise<boolean>) => {
  const emit = vi.fn();
  (window as unknown as { loadkit: unknown }).loadkit = {
    onGamepadIntent: () => () => {}, gamepadHeld, testChannel: { enabled: async () => true, emit },
  };
  return emit;
};
const presses = (emit: ReturnType<typeof vi.fn>) =>
  emit.mock.calls.map(([e]) => e as { t: string }).filter((e) => e.t === 'press');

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
  it('never acts on a press still waiting on the check once the hook is gone', async () => {
    let release: ((held: boolean) => void) | undefined;
    setLoadkit(() => new Promise<boolean>((r) => { release = r; }));
    const onMenu = vi.fn();
    const store = createStore();
    const { unmount } = renderHook(() => useInput(vi.fn(), onMenu), { wrapper: wrap(store) });
    poller.emit!('menu');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    unmount();
    release!(false);
    await flush();
    expect(onMenu).not.toHaveBeenCalled();
    expect(store.get(modalityAtom)).not.toBe('gamepad');
  });
});

describe('useInput — what the test channel is told about each Chromium press', () => {
  it('reports a held Chromium press as held', async () => {
    const emit = withTestChannel(async () => true);
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(createStore()) });
    poller.emit!('down');
    await flush();
    expect(presses(emit)).toEqual([{ t: 'press', path: 'chromium', intent: 'down', fate: 'held' }]);
    unmount();
  });

  it('reports an acted press as acted', async () => {
    const emit = withTestChannel(async () => false);
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(createStore()) });
    poller.emit!('down');
    await flush();
    expect(presses(emit)).toEqual([{ t: 'press', path: 'chromium', intent: 'down', fate: 'acted' }]);
    unmount();
  });

  it('reports a repeat inside 40 ms as folded', async () => {
    const emit = withTestChannel(async () => false);
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(createStore()) });
    poller.emit!('down');
    poller.emit!('down');
    await flush();
    expect(presses(emit).map((p) => (p as unknown as { fate: string }).fate)).toEqual(['acted', 'folded']);
    unmount();
  });

  const withEvdev = (emit: ReturnType<typeof vi.fn>) => {
    let evdev: ((i: NavIntent, node?: string) => void) | undefined;
    (window.loadkit as unknown as { onGamepadIntent: unknown }).onGamepadIntent = (cb: (i: NavIntent, node?: string) => void) => { evdev = cb; return () => {}; };
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(createStore()) });
    return { evdev: (i: NavIntent, node?: string) => evdev!(i, node), unmount, emit };
  };

  it('reports an evdev intent that acts as acted, with the device node main sent', async () => {
    const emit = withTestChannel(async () => false);
    const { evdev, unmount } = withEvdev(emit);
    evdev('down', '/dev/input/event3');
    await flush();
    expect(presses(emit)).toEqual([{ t: 'press', path: 'evdev', intent: 'down', fate: 'acted', node: '/dev/input/event3' }]);
    unmount();
  });

  it('counts one physical press as acted once when Chromium delivers it first', async () => {
    const emit = withTestChannel(async () => false);
    const { evdev, unmount } = withEvdev(emit);
    poller.emit!('down');
    await flush();
    evdev('down', '/dev/input/event3');
    await flush();
    expect(presses(emit)).toEqual([
      { t: 'press', path: 'chromium', intent: 'down', fate: 'acted' },
      { t: 'press', path: 'evdev', intent: 'down', fate: 'folded', node: '/dev/input/event3' },
    ]);
    unmount();
  });

  it('counts one physical press as acted once when evdev delivers it first', async () => {
    const emit = withTestChannel(async () => false);
    const { evdev, unmount } = withEvdev(emit);
    evdev('down', '/dev/input/event3');
    poller.emit!('down');
    await flush();
    expect(presses(emit)).toEqual([
      { t: 'press', path: 'evdev', intent: 'down', fate: 'acted', node: '/dev/input/event3' },
      { t: 'press', path: 'chromium', intent: 'down', fate: 'folded' },
    ]);
    unmount();
  });
});

describe('useInput — while loadkit-engine reads the pads', () => {
  it('ignores Chromium until the engine lets go of them', async () => {
    let owns!: (owns: boolean) => void;
    (window as unknown as { loadkit: unknown }).loadkit = {
      onGamepadIntent: () => () => {}, gamepadHeld: async () => false, onEngineOwnsPads: (cb: typeof owns) => { owns = cb; return () => {}; },
    };
    const store = createStore();
    const { unmount } = renderHook(() => useInput(vi.fn(), vi.fn()), { wrapper: wrap(store) });
    owns(true);
    poller.emit!('down');
    await flush();
    expect(store.get(modalityAtom)).not.toBe('gamepad');
    owns(false);
    poller.emit!('down');
    await flush();
    expect(store.get(modalityAtom)).toBe('gamepad');
    unmount();
  });
});
