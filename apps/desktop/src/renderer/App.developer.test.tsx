import { act, fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { mkStatus } from './components/settings/developer.test-utils';

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>library screen</div> }));
vi.mock('./screens/Settings', () => ({
  // Stands in for the real screen: owns its section state like the real one does.
  Settings: ({ initialSection }: { initialSection?: string }) => {
    const [section, setSection] = useState(initialSection ?? 'display');
    return <div><span data-testid="section">{section}</span><button onClick={() => setSection('display')}>go display</button></div>;
  },
}));

function setup(os: 'linux' | 'macos', unlocked = true) {
  const status = mkStatus({ unlocked, access: { on: true, user: 'deck', port: 2222, endsAt: Date.now() + 600_000 } });
  (window as any).loadkit = {
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })),
    getCatalog: vi.fn(async () => []),
    getPlatformInfo: vi.fn(async () => ({ os, nodePlatform: os, isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
    getTelemetry: vi.fn(async () => ({ decided: true, enabled: false })),
    onInstallProgress: vi.fn(() => () => {}),
    developer: { onChanged: vi.fn((cb: (s: unknown) => void) => { cb(status); return () => {}; }) },
  };
  render(<Provider store={createStore()}><App /></Provider>);
}

describe('App developer badge', () => {
  it('every badge press lands on Settings → Developer, including a second one after moving away', async () => {
    setup('linux');
    fireEvent.click(await screen.findByTestId('developer-badge'));
    expect((await screen.findByTestId('section')).textContent).toBe('developer');
    fireEvent.click(screen.getByText('go display'));
    expect(screen.getByTestId('section').textContent).toBe('display');
    fireEvent.click(screen.getByTestId('developer-badge'));
    expect(screen.getByTestId('section').textContent).toBe('developer');
  });

  it('never shows while the section is hidden (it would route nowhere)', async () => {
    setup('linux', false);
    await screen.findByText('library screen');
    await act(async () => {});
    expect(screen.queryByTestId('developer-badge')).toBeNull();
  });

  it('never shows on non-Linux', async () => {
    setup('macos');
    await screen.findByText('library screen');
    await act(async () => {});
    expect(screen.queryByTestId('developer-badge')).toBeNull();
  });
});
