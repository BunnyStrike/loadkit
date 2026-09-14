import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@shared/types';
import { sessionAtom } from './lib/session';
import { App } from './App';

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/TopBar', () => ({ TopBar: ({ onAccount, onHome }: { onAccount: () => void; onHome: () => void }) => <><button onClick={onAccount}>Account</button><button onClick={onHome}>Home</button></> }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: ({ favorites }: { favorites: string[] }) => <div>Favorites: {favorites.join(',')}</div> }));
vi.mock('./screens/Login', () => ({ Login: ({ onAuthed }: { onAuthed: (session: Session) => void }) => <button onClick={() => onAuthed({ userId: 'new-user', email: 'new@example.test' })}>Complete login</button> }));
vi.mock('./screens/Account', () => ({ Account: ({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) => <><p>{session.email}</p><button onClick={onSignedOut}>Complete sign out</button></> }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function setup() {
  const session = deferred<Session | null>();
  const library = deferred<{ favorites: string[]; recent: [] }>();
  (window as any).loadkit = {
    getSession: vi.fn(() => session.promise), getLibrary: vi.fn(() => library.promise),
    getCatalog: vi.fn(async () => []), getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
  };
  const store = createStore();
  render(<Provider store={store}><App /></Provider>);
  return { session, library, store };
}

describe('App session response ordering', () => {
  it('keeps a completed login when startup getSession returns stale null', async () => {
    const { session, store } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete login' }));
    await screen.findByText('new@example.test');
    await act(async () => { session.resolve(null); });
    expect(store.get(sessionAtom)?.userId).toBe('new-user');
    expect(screen.getByText('new@example.test')).toBeInTheDocument();
  });

  it('keeps sign-out clear when startup identity and library data arrive late', async () => {
    const { session, library, store } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete login' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Complete sign out' }));
    await act(async () => {
      session.resolve({ userId: 'old-user', email: 'old@example.test' });
      library.resolve({ favorites: ['private-favorite'], recent: [] });
    });
    await waitFor(() => expect(store.get(sessionAtom)).toBeNull());
    expect(screen.queryByText(/private-favorite/)).not.toBeInTheDocument();
    expect(screen.queryByText('old@example.test')).not.toBeInTheDocument();
  });
});
