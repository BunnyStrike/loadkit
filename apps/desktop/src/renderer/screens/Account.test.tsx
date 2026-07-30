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

  it('focuses the Sign out button directly on mount, not the root (previously nothing was ever focused)', () => {
    render(<Account session={{ userId: 'u1', email: 'a@b.com' }} onBack={() => {}} onSignedOut={() => {}} />);
    // Focusing the root and hoping trackChildren delegates was the previous approach; CDP
    // measurement of that same pattern on Library, with an empty catalog, showed focus landing
    // on and staying on the empty root container. Target the real leaf directly instead.
    expect(setFocus).toHaveBeenCalledWith('account-signout');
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
});
