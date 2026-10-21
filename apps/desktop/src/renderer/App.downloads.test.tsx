import { act, fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>library screen</div> }));
vi.mock('./screens/Downloads', () => ({
  Downloads: ({ installs, onOpenGame, onOpenRecipe }: any) => (
    <div>
      <span>downloads screen, installs {installs.size}</span>
      <button onClick={() => onOpenGame({ installed: null, owned: { store: 'steam', appId: '1', name: 'G' }, game: null, applicableRecipes: [] })}>open game</button>
      <button onClick={() => onOpenRecipe({ id: 'r', title: 'R', category: 'fix', steps: [] }, { installDir: '/x', gameKey: 'steam:1' })}>open recipe</button>
    </div>
  ),
}));
vi.mock('./screens/GameDetails', () => ({ GameDetails: ({ onBack }: any) => <button onClick={onBack}>game details back</button> }));
vi.mock('./screens/RecipeView', () => ({ RecipeView: ({ onBack }: any) => <button onClick={onBack}>recipe back</button> }));

let pushInstall: (p: unknown) => void = () => {};
function setup() {
  (window as any).loadkit = {
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })),
    getCatalog: vi.fn(async () => []), getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
    getTelemetry: vi.fn(async () => ({ decided: true, enabled: false })),
    onInstallProgress: vi.fn((cb) => { pushInstall = cb; return () => {}; }),
  };
  render(<Provider store={createStore()}><App /></Provider>);
}

describe('App Downloads route', () => {
  it('an install seen before opening the page is on the page', async () => {
    setup();
    await screen.findByText('library screen');
    act(() => pushInstall({ id: 'retroarch', phase: 'download', percent: 10 }));
    fireEvent.click(screen.getByRole('button', { name: 'Downloads' }));
    expect(await screen.findByText('downloads screen, installs 1')).toBeTruthy();
  });

  it.each([['open game', 'game details back'], ['open recipe', 'recipe back']])('Back from %s returns to Downloads', async (open, back) => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }));
    fireEvent.click(await screen.findByRole('button', { name: open }));
    fireEvent.click(await screen.findByRole('button', { name: back }));
    expect(await screen.findByText(/downloads screen/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByText('library screen')).toBeTruthy();
  });

  it('Escape from a recipe opened in Downloads returns to Downloads', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }));
    fireEvent.click(await screen.findByRole('button', { name: 'open recipe' }));
    await screen.findByText('recipe back');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByText(/downloads screen/)).toBeTruthy();
  });
});
