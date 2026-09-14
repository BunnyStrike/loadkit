import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { createStore, Provider } from 'jotai';
import { NoControllerHint } from './NoControllerHint';
import { platformAtom, sawNonGamepadInputAtom } from '../input/inputMode';
import type { PlatformInfo } from '@shared/types';
import type { GamepadPollerStatus } from '../input/GamepadPoller';

const gameMode: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: true, deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 } };
const desktop: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } };

const DISCONNECTED: GamepadPollerStatus = { connected: false, padCount: 0, nonStandard: false, hasInput: false };
// Pad visible, but silent — the Steam Machine failure mode: Steam Input exposes multiple
// emulated pads and only feeds one, so a connected pad is not proof the bug is absent.
const CONNECTED_SILENT: GamepadPollerStatus = {
  connected: true, padCount: 2, id: 'Microsoft X-Box 360 pad 0', mapping: 'standard', nonStandard: false, hasInput: false,
};
const CONNECTED_WITH_INPUT: GamepadPollerStatus = {
  connected: true, padCount: 2, id: 'Microsoft X-Box 360 pad 2', mapping: 'standard', nonStandard: false, hasInput: true,
};

const NO_READER_SIGNAL = { devices: 0, eventsRead: 0, intentsEmitted: 0 };
const DESKTOP_LAYOUT_READER_SIGNAL = { devices: 1, eventsRead: 0, intentsEmitted: 0 };

function renderHint(
  platform: PlatformInfo,
  getStatus: () => GamepadPollerStatus,
  getReaderStats: () => Promise<{ devices: number; eventsRead: number; intentsEmitted: number }> = async () => NO_READER_SIGNAL,
  sawNonGamepadInput = false,
) {
  const store = createStore();
  store.set(platformAtom, platform);
  store.set(sawNonGamepadInputAtom, sawNonGamepadInput);
  const result = render(
    <Provider store={store}>
      <NoControllerHint getStatus={getStatus} getReaderStats={getReaderStats} graceMs={5000} pollIntervalMs={500} />
    </Provider>,
  );
  return { store, ...result };
}

// Every test below awaits a real (fake-timer) macrotask AND flushes the microtask the
// readerStats poll's `.then()` resolves on — see the "act() warnings" fix: mixing this async form
// with the old synchronous `act(() => vi.advanceTimersByTime(...))` is exactly what left the async
// poll's state update unwrapped in the pre-existing tests (a real, reproduced warning per the
// review). `vi.advanceTimersByTimeAsync` flushes pending microtasks between timer ticks, so a
// `getReaderStats` promise scheduled mid-advance is always resolved (and its `.then()` flushed)
// before this returns.
async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

let hasFocusSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  // Default every test to a focused document (the common case) unless it overrides this itself —
  // keeps the pre-existing tests, which never cared about focus, deterministic rather than at the
  // mercy of jsdom's real (and environment-dependent) document.hasFocus().
  hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  hasFocusSpy.mockRestore();
});

describe('NoControllerHint', () => {
  it('shows the hint: game mode + no gamepad + past the grace period', async () => {
    renderHint(gameMode, () => DISCONNECTED);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    await advance(5000);
    expect(screen.getByTestId('no-controller-hint')).toBeTruthy();
    expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/Controller Settings/);
  });

  it('does NOT show once real input has been seen (a connected-but-silent pad is not enough)', async () => {
    let status = CONNECTED_SILENT;
    renderHint(gameMode, () => status);
    await advance(500); // poll picks up real input
    status = CONNECTED_WITH_INPUT;
    await advance(5000); // past grace too
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('does NOT show on a plain desktop (not game mode, generic-desktop) even with no gamepad', async () => {
    renderHint(desktop, () => DISCONNECTED);
    await advance(10000);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('does NOT show while still inside the grace period', async () => {
    renderHint(gameMode, () => DISCONNECTED);
    await advance(4999);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('shows "no controller detected" when NO gamepad is visible at all', async () => {
    renderHint(gameMode, () => DISCONNECTED);
    await advance(5000);
    const hint = screen.getByTestId('no-controller-hint');
    expect(hint.textContent).toMatch(/No controller detected/);
    expect(hint.textContent).not.toMatch(/Controller detected \(/);
  });

  it('shows a distinct "pad visible but silent" message, including pad count and id, when a pad is connected but produces no input', async () => {
    renderHint(gameMode, () => CONNECTED_SILENT);
    await advance(5000);
    const hint = screen.getByTestId('no-controller-hint');
    expect(hint.textContent).toMatch(/Controller detected/);
    expect(hint.textContent).toMatch(/2 pads/);
    expect(hint.textContent).toMatch(/Microsoft X-Box 360 pad 0/);
    expect(hint.textContent).not.toMatch(/^No controller detected/);
  });

  it('never shows once a pad has produced input, even if it later goes silent again', async () => {
    let status: GamepadPollerStatus = CONNECTED_WITH_INPUT;
    renderHint(gameMode, () => status);
    await advance(500); // poll sees hasInput -> sticky
    status = CONNECTED_SILENT; // pad stops sending (e.g. released) — must stay hidden
    await advance(5000);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  describe('document focus diagnosis', () => {
    it('shows the focus-specific message when the document is NOT focused, even with no pad', async () => {
      hasFocusSpy.mockReturnValue(false);
      renderHint(gameMode, () => DISCONNECTED);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/doesn't have input focus/);
      expect(hint.textContent).not.toMatch(/Controller Settings/);
    });

    it('shows the Steam Input message (not the focus message) when focused with no pad', async () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => DISCONNECTED);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/No controller detected/);
      expect(hint.textContent).not.toMatch(/doesn't have input focus/);
    });

    it('shows the silent-pad message (not the focus message) when focused with a connected-but-silent pad', async () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => CONNECTED_SILENT);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Controller detected/);
      expect(hint.textContent).not.toMatch(/doesn't have input focus/);
    });

    it('shows nothing once a pad delivers real input, regardless of focus state', async () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => CONNECTED_WITH_INPUT);
      await advance(500); // poll sees hasInput -> sticky
      await advance(5000);
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });

    it('updates the message when a blur/focus event fires, without waiting for the poll interval', async () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => DISCONNECTED);
      await advance(5000);
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);

      // Window loses focus (e.g. Steam overlay) — re-evaluated immediately via the 'blur'
      // listener, not on the next poll tick.
      hasFocusSpy.mockReturnValue(false);
      await act(async () => { window.dispatchEvent(new Event('blur')); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/doesn't have input focus/);

      // Window regains focus — flips back immediately via the 'focus' listener.
      hasFocusSpy.mockReturnValue(true);
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);
    });
  });

  describe('desktopLayout — Steam feeding the desktop layout instead of the gamepad', () => {
    it('shows the desktopLayout message when the reader reports devices open, zero intents emitted, AND non-gamepad input has been observed', async () => {
      renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL, true);
      // First timer tick past the grace period AND lets the async getReaderStats() poll resolve
      // (advanceTimersByTimeAsync flushes the microtask its .then() is queued on).
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Use Desktop Configuration in Launcher/);
      expect(hint.textContent).not.toMatch(/No controller detected/);
    });

    it('takes precedence over noPad: same platform/status/reader signal, only sawNonGamepadInputSinceLaunch differs', async () => {
      renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL, false);
      await advance(5000);
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);
    });

    // Regression test for the reviewer's "fresh-launch misfire" finding: readerDevicesOpen>0 &&
    // intentsEmitted===0 is ALSO exactly what a healthy, untouched Game Mode session looks like —
    // Steam's evdev nodes for the emulated pad open within a second of ANY launch, and the operator
    // simply hasn't pressed anything yet. Without the non-gamepad-input discriminator, this would
    // wrongly show desktopLayout for every operator, whether or not their config is actually broken.
    it('healthy launch, untouched — devices open, zero intents, past grace, but the renderer has observed NO non-gamepad input — falls through to noPad, not desktopLayout', async () => {
      renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL, false);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/No controller detected/);
      expect(hint.textContent).not.toMatch(/Use Desktop Configuration in Launcher/);
    });

    it('shows desktopLayout once the renderer has observed a real keydown (sawNonGamepadInputAtom true) — see useInput.test.tsx for the event that sets this atom', async () => {
      const { store } = renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL, false);
      await advance(4000); // still inside grace — must not show yet regardless of the atom
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
      // e.g. useInput.ts's real keydown listener fired — this atom write triggers a re-render of
      // NoControllerHint (it reads the atom via useAtomValue), so it must go through act() too.
      act(() => { store.set(sawNonGamepadInputAtom, true); });
      await advance(1000); // past grace now
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/Use Desktop Configuration in Launcher/);
    });

    it('shows desktopLayout when the only non-gamepad input observed was a mousemove (no keydown at all)', async () => {
      // The component only ever consumes the boolean atom — this test documents that a
      // mousemove-only session (no key ever pressed) is just as valid a discriminator as a
      // keydown, matching useInput.ts wiring both mousemove and keydown to the same atom.
      renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL, true);
      await advance(5000);
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/Use Desktop Configuration in Launcher/);
    });

    it('does NOT show desktopLayout when a pad IS connected (silentPad still applies), even with non-gamepad input observed', async () => {
      renderHint(gameMode, () => CONNECTED_SILENT, async () => DESKTOP_LAYOUT_READER_SIGNAL, true);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Controller detected/);
      expect(hint.textContent).not.toMatch(/Use Desktop Configuration in Launcher/);
    });

    it('does NOT show once real input has been seen, even with the desktopLayout reader signal and non-gamepad input observed', async () => {
      const status: GamepadPollerStatus = CONNECTED_WITH_INPUT;
      renderHint(gameMode, () => status, async () => DESKTOP_LAYOUT_READER_SIGNAL, true);
      await advance(500); // hasInput -> sticky
      await advance(5000);
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });

    it('is never desktopLayout once intents have actually been emitted, even with non-gamepad input observed', async () => {
      renderHint(gameMode, () => DISCONNECTED, async () => ({ devices: 1, eventsRead: 10, intentsEmitted: 3 }), true);
      await advance(5000);
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/No controller detected/);
      expect(hint.textContent).not.toMatch(/Use Desktop Configuration in Launcher/);
    });
  });

  describe('Fix — evdev-delivered intents count as controller input (window.loadkit.onGamepadIntent)', () => {
    afterEach(() => {
      delete (window as unknown as { loadkit?: unknown }).loadkit;
    });

    it('hides the hint once an evdev intent arrives, even though the Chromium-side status never reports input', async () => {
      let deliver: ((intent: string) => void) | undefined;
      (window as unknown as { loadkit: unknown }).loadkit = {
        onGamepadIntent: (cb: (intent: string) => void) => { deliver = cb; return () => {}; },
      };
      renderHint(gameMode, () => DISCONNECTED);
      await advance(4000); // still inside grace
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
      expect(deliver).toBeTypeOf('function');
      act(() => { deliver!('confirm'); });
      await advance(1000); // past grace now — must stay hidden, not show "No controller detected"
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });

    it('still shows past grace when window.loadkit.onGamepadIntent never delivers anything', async () => {
      (window as unknown as { loadkit: unknown }).loadkit = {
        onGamepadIntent: () => () => {},
      };
      renderHint(gameMode, () => DISCONNECTED);
      await advance(5000);
      expect(screen.getByTestId('no-controller-hint')).toBeTruthy();
    });

    it('stays hidden across a later silent/disconnected status, same as the Chromium-hasInput sticky behaviour', async () => {
      let deliver: ((intent: string) => void) | undefined;
      (window as unknown as { loadkit: unknown }).loadkit = {
        onGamepadIntent: (cb: (intent: string) => void) => { deliver = cb; return () => {}; },
      };
      renderHint(gameMode, () => DISCONNECTED);
      act(() => { deliver!('down'); });
      await advance(5000);
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });
  });

  describe('reader-stats poll pauses when there is nothing to diagnose (MINOR 1)', () => {
    it('never calls getReaderStats at all on a device class that never expects a controller', async () => {
      const getReaderStats = vi.fn(async () => DESKTOP_LAYOUT_READER_SIGNAL);
      renderHint(desktop, () => DISCONNECTED, getReaderStats);
      await advance(10000);
      expect(getReaderStats).not.toHaveBeenCalled();
    });

    it('stops polling getReaderStats once real input has been seen (pre-existing sticky behaviour, still holds)', async () => {
      let hasInputSeen = false;
      const getReaderStats = vi.fn(async () => DESKTOP_LAYOUT_READER_SIGNAL);
      renderHint(gameMode, () => (hasInputSeen ? CONNECTED_WITH_INPUT : DISCONNECTED), getReaderStats);
      await advance(500);
      hasInputSeen = true;
      await advance(500); // poll picks up hasInput -> sticky, readerStats poll stops too
      const callsAtStop = getReaderStats.mock.calls.length;
      await advance(5000);
      expect(getReaderStats.mock.calls.length).toBe(callsAtStop);
    });

    it('pauses on window blur and resumes on focus', async () => {
      hasFocusSpy.mockReturnValue(true);
      const getReaderStats = vi.fn(async () => DESKTOP_LAYOUT_READER_SIGNAL);
      renderHint(gameMode, () => DISCONNECTED, getReaderStats);
      await advance(2000);
      const callsBeforeBlur = getReaderStats.mock.calls.length;
      expect(callsBeforeBlur).toBeGreaterThan(0);

      hasFocusSpy.mockReturnValue(false);
      await act(async () => { window.dispatchEvent(new Event('blur')); });
      await advance(3000); // would be several more ticks if still polling
      expect(getReaderStats.mock.calls.length).toBe(callsBeforeBlur);

      hasFocusSpy.mockReturnValue(true);
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      await advance(1000);
      expect(getReaderStats.mock.calls.length).toBeGreaterThan(callsBeforeBlur);
    });

    it('pauses when the document goes hidden (visibilitychange) and resumes when visible again', async () => {
      const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
      const getReaderStats = vi.fn(async () => DESKTOP_LAYOUT_READER_SIGNAL);
      renderHint(gameMode, () => DISCONNECTED, getReaderStats);
      await advance(2000);
      const callsBeforeHidden = getReaderStats.mock.calls.length;
      expect(callsBeforeHidden).toBeGreaterThan(0);

      hiddenSpy.mockReturnValue(true);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await advance(3000);
      expect(getReaderStats.mock.calls.length).toBe(callsBeforeHidden);

      hiddenSpy.mockReturnValue(false);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await advance(1000);
      expect(getReaderStats.mock.calls.length).toBeGreaterThan(callsBeforeHidden);

      hiddenSpy.mockRestore();
    });
  });
});
