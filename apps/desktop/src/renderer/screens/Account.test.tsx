import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { Account } from './Account';

// Account previously called setFocus NOWHERE — a controller-only user landed here with nothing
// focused. Mock only `setFocus` (useFocusable/init stay real) so we can assert it's called on
// mount without depending on jsdom's lack of a layout engine.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

init({ debug: false });

describe('Account', () => {
  beforeEach(() => {
    (window as unknown as { loadkit: unknown }).loadkit = { signOut: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(setFocus).mockClear();
  });

  it('focuses Back on mount so entering Account cannot accidentally sign out', () => {
    render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={() => {}} />);
    // Focusing the root and hoping trackChildren delegates was the previous approach; CDP
    // measurement of that same pattern on Library, with an empty catalog, showed focus landing
    // on and staying on the empty root container. Target the real leaf directly instead.
    expect(setFocus).toHaveBeenCalledWith('account-back');
    expect(setFocus).not.toHaveBeenCalledWith('account-root');
  });

  it('shows the signed-in email and name', () => {
    render(<Account session={{ userId: 'u1', email: 'a@b.com', name: 'Ann' }} onBack={() => {}} onSignedOut={() => {}} />);
    expect(screen.getByText('a@b.com')).toBeTruthy();
    expect(screen.getByText('Ann')).toBeTruthy();
  });

  it('signs out and calls onSignedOut', async () => {
    const onSignedOut = vi.fn();
    const lk = (window as unknown as { loadkit: { signOut: ReturnType<typeof vi.fn> } }).loadkit;
    render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={onSignedOut} />);
    fireEvent.click(screen.getByTestId('account-signout'));
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
    expect(lk.signOut).toHaveBeenCalled();
  });

  describe('store rows', () => {
    const gogLike = () => ({ getLibrary: vi.fn(async () => ({ available: true, source: 'cache', connection: null, games: [] })), cancel: vi.fn(async () => {}) });
    const stores = (battlenet: boolean) => {
      (window as unknown as { loadkit: unknown }).loadkit = {
        signOut: vi.fn(),
        steam: { getLibrary: vi.fn(async () => ({ configured: true, connection: null, games: [], source: 'live' })), cancelLink: vi.fn(async () => {}) },
        gog: gogLike(), epic: gogLike(),
        battleNetStatus: vi.fn(async () => ({ supported: battlenet, installed: battlenet })), openBattleNet: vi.fn(async () => ({ ok: true })),
      };
    };

    it('lists Steam, Epic and GOG as rows, plus Battle.net only when it is detected', async () => {
      stores(false);
      const view = render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={() => {}} />);
      await screen.findByRole('button', { name: 'Connect Steam' });
      expect(['Steam', 'Epic', 'GOG'].every((n) => screen.getByRole('region', { name: `${n} connection` }))).toBe(true);
      expect(screen.queryByRole('region', { name: 'Battle.net connection' })).toBeNull();
      view.unmount();
      stores(true);
      render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={() => {}} />);
      expect(await screen.findByRole('region', { name: 'Battle.net connection' })).toBeTruthy();
      expect(screen.getByText('Detected')).toBeTruthy();
      expect(screen.getByText('Found on this device. Opens the launcher.')).toBeTruthy();
    });

    it('with nothing connected, focus moves to the first row\'s primary', async () => {
      stores(false);
      render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={() => {}} />);
      await screen.findByRole('button', { name: 'Connect Steam' });
      await waitFor(() => expect(setFocus).toHaveBeenCalledWith('steam-primary'));
    });
  });
});
