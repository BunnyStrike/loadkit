import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { createStore, Provider } from 'jotai';
import { NoControllerHint } from './NoControllerHint';
import { platformAtom } from '../input/inputMode';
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
) {
  const store = createStore();
  store.set(platformAtom, platform);
  return render(
    <Provider store={store}>
      <NoControllerHint getStatus={getStatus} getReaderStats={getReaderStats} graceMs={5000} pollIntervalMs={500} />
    </Provider>,
  );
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
  it('shows the hint: game mode + no gamepad + past the grace period', () => {
    renderHint(gameMode, () => DISCONNECTED);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByTestId('no-controller-hint')).toBeTruthy();
    expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/Controller Settings/);
  });

  it('does NOT show once real input has been seen (a connected-but-silent pad is not enough)', () => {
    let status = CONNECTED_SILENT;
    renderHint(gameMode, () => status);
    act(() => { status = CONNECTED_WITH_INPUT; vi.advanceTimersByTime(500); }); // poll picks up real input
    act(() => { vi.advanceTimersByTime(5000); }); // past grace too
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('does NOT show on a plain desktop (not game mode, generic-desktop) even with no gamepad', () => {
    renderHint(desktop, () => DISCONNECTED);
    act(() => { vi.advanceTimersByTime(10000); });
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('does NOT show while still inside the grace period', () => {
    renderHint(gameMode, () => DISCONNECTED);
    act(() => { vi.advanceTimersByTime(4999); });
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  it('shows "no controller detected" when NO gamepad is visible at all', () => {
    renderHint(gameMode, () => DISCONNECTED);
    act(() => { vi.advanceTimersByTime(5000); });
    const hint = screen.getByTestId('no-controller-hint');
    expect(hint.textContent).toMatch(/No controller detected/);
    expect(hint.textContent).not.toMatch(/Controller detected \(/);
  });

  it('shows a distinct "pad visible but silent" message, including pad count and id, when a pad is connected but produces no input', () => {
    renderHint(gameMode, () => CONNECTED_SILENT);
    act(() => { vi.advanceTimersByTime(5000); });
    const hint = screen.getByTestId('no-controller-hint');
    expect(hint.textContent).toMatch(/Controller detected/);
    expect(hint.textContent).toMatch(/2 pads/);
    expect(hint.textContent).toMatch(/Microsoft X-Box 360 pad 0/);
    expect(hint.textContent).not.toMatch(/^No controller detected/);
  });

  it('never shows once a pad has produced input, even if it later goes silent again', () => {
    let status: GamepadPollerStatus = CONNECTED_WITH_INPUT;
    renderHint(gameMode, () => status);
    act(() => { vi.advanceTimersByTime(500); }); // poll sees hasInput -> sticky
    status = CONNECTED_SILENT; // pad stops sending (e.g. released) — must stay hidden
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
  });

  describe('document focus diagnosis', () => {
    it('shows the focus-specific message when the document is NOT focused, even with no pad', () => {
      hasFocusSpy.mockReturnValue(false);
      renderHint(gameMode, () => DISCONNECTED);
      act(() => { vi.advanceTimersByTime(5000); });
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/doesn't have input focus/);
      expect(hint.textContent).not.toMatch(/Controller Settings/);
    });

    it('shows the Steam Input message (not the focus message) when focused with no pad', () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => DISCONNECTED);
      act(() => { vi.advanceTimersByTime(5000); });
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/No controller detected/);
      expect(hint.textContent).not.toMatch(/doesn't have input focus/);
    });

    it('shows the silent-pad message (not the focus message) when focused with a connected-but-silent pad', () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => CONNECTED_SILENT);
      act(() => { vi.advanceTimersByTime(5000); });
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Controller detected/);
      expect(hint.textContent).not.toMatch(/doesn't have input focus/);
    });

    it('shows nothing once a pad delivers real input, regardless of focus state', () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => CONNECTED_WITH_INPUT);
      act(() => { vi.advanceTimersByTime(500); }); // poll sees hasInput -> sticky
      act(() => { vi.advanceTimersByTime(5000); });
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });

    it('updates the message when a blur/focus event fires, without waiting for the poll interval', () => {
      hasFocusSpy.mockReturnValue(true);
      renderHint(gameMode, () => DISCONNECTED);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);

      // Window loses focus (e.g. Steam overlay) — re-evaluated immediately via the 'blur'
      // listener, not on the next poll tick.
      hasFocusSpy.mockReturnValue(false);
      act(() => { window.dispatchEvent(new Event('blur')); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/doesn't have input focus/);

      // Window regains focus — flips back immediately via the 'focus' listener.
      hasFocusSpy.mockReturnValue(true);
      act(() => { window.dispatchEvent(new Event('focus')); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);
    });
  });

  describe('desktopLayout — Steam feeding the desktop layout instead of the gamepad', () => {
    it('shows the desktopLayout message when the reader reports devices open but zero intents emitted', async () => {
      renderHint(gameMode, () => DISCONNECTED, async () => DESKTOP_LAYOUT_READER_SIGNAL);
      // First timer tick past the grace period AND lets the async getReaderStats() poll resolve
      // (advanceTimersByTimeAsync flushes the microtask its .then() is queued on).
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Use Desktop Configuration in Launcher/);
      expect(hint.textContent).not.toMatch(/No controller detected/);
    });

    it('takes precedence over noPad: same platform/status, only the reader signal differs', async () => {
      // Baseline: no reader signal -> the pre-existing noPad message.
      renderHint(gameMode, () => DISCONNECTED, async () => NO_READER_SIGNAL);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/No controller detected/);
    });

    it('does NOT show desktopLayout when a pad IS connected (silentPad still applies)', async () => {
      renderHint(gameMode, () => CONNECTED_SILENT, async () => DESKTOP_LAYOUT_READER_SIGNAL);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      const hint = screen.getByTestId('no-controller-hint');
      expect(hint.textContent).toMatch(/Controller detected/);
      expect(hint.textContent).not.toMatch(/Use Desktop Configuration in Launcher/);
    });

    it('does NOT show once real input has been seen, even with the desktopLayout reader signal', async () => {
      let status: GamepadPollerStatus = CONNECTED_WITH_INPUT;
      renderHint(gameMode, () => status, async () => DESKTOP_LAYOUT_READER_SIGNAL);
      await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // hasInput -> sticky
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    });
  });
});
