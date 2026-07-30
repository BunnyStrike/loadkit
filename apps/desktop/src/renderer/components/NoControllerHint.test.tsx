import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { createStore, Provider } from 'jotai';
import { NoControllerHint } from './NoControllerHint';
import { platformAtom } from '../input/inputMode';
import type { PlatformInfo } from '@shared/types';
import type { GamepadPollerStatus } from '../input/GamepadPoller';

const gameMode: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: true, deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 } };
const desktop: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } };

const DISCONNECTED: GamepadPollerStatus = { connected: false, nonStandard: false };
const CONNECTED: GamepadPollerStatus = { connected: true, id: 'Xbox', mapping: 'standard', nonStandard: false };

function renderHint(platform: PlatformInfo, getStatus: () => GamepadPollerStatus) {
  const store = createStore();
  store.set(platformAtom, platform);
  return render(<Provider store={store}><NoControllerHint getStatus={getStatus} graceMs={5000} pollIntervalMs={500} /></Provider>);
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('NoControllerHint', () => {
  it('shows the hint: game mode + no gamepad + past the grace period', () => {
    renderHint(gameMode, () => DISCONNECTED);
    expect(screen.queryByTestId('no-controller-hint')).toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByTestId('no-controller-hint')).toBeTruthy();
    expect(screen.getByTestId('no-controller-hint').textContent).toMatch(/Controller Settings/);
  });

  it('does NOT show once a gamepad has connected', () => {
    let status = DISCONNECTED;
    renderHint(gameMode, () => status);
    act(() => { status = CONNECTED; vi.advanceTimersByTime(500); }); // poll interval picks up the connect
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
});
