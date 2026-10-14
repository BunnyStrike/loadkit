import { act, fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';

// jsdom key events are untrusted; the shortcut gate requires a real keyboard, so vouch for them.
vi.mock('./lib/shortcuts', async (orig) => {
  const actual = await orig<typeof import('./lib/shortcuts')>();
  return { ...actual, matchShortcut: (i: Parameters<typeof actual.matchShortcut>[0]) => actual.matchShortcut({ ...i, isTrusted: true }) };
});
vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>library screen</div> }));
vi.mock('./screens/Settings', () => ({ Settings: () => <div>settings screen</div> }));

function setup() {
  (window as any).loadkit = {
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })),
    getCatalog: vi.fn(async () => []), getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
    getTelemetry: vi.fn(async () => ({ decided: true, enabled: false })),
  };
  render(<Provider store={createStore()}><App /></Provider>);
}

describe('App search', () => {
  it('Ctrl+F from Settings lands on Home with the search field open and focused', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByText('settings screen');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true })); });
    expect(await screen.findByText('library screen')).toBeTruthy();
    const input = screen.getByPlaceholderText('Search');
    expect(document.activeElement).toBe(input);
  });

  it('pressing the magnifier opens the field and focuses it', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search'));
  });
});
