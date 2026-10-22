import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Account } from './Account';

init({ debug: false });

describe('Account email verification', () => {
  let lk: { signOut: ReturnType<typeof vi.fn>; openAccountPage: ReturnType<typeof vi.fn>; getSession: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    lk = {
      signOut: vi.fn(),
      openAccountPage: vi.fn().mockResolvedValue(undefined),
      getSession: vi.fn().mockResolvedValue({ userId: 'u1', email: 'a@b.com', emailVerified: false }),
    };
    (window as unknown as { loadkit: unknown }).loadkit = lk;
  });
  const show = (emailVerified?: boolean) =>
    render(<Account session={{ userId: 'u1', email: 'a@b.com', ...(emailVerified === undefined ? {} : { emailVerified }) }} onBack={() => {}} onSignedOut={() => {}} />);

  it('says nothing about verification when the server did not report it', () => {
    show();
    expect(screen.queryByTestId('account-email-verified')).toBeNull();
    expect(screen.queryByTestId('account-email-unverified')).toBeNull();
    expect(screen.queryByTestId('account-verify-email')).toBeNull();
  });

  it('shows Verified with no action', () => {
    show(true);
    expect(screen.getByTestId('account-email-verified').textContent).toBe('Verified');
    expect(screen.queryByTestId('account-verify-email')).toBeNull();
  });

  it('offers Verify email, which opens the hosted account page', async () => {
    show(false);
    expect(screen.getByTestId('account-email-unverified').textContent).toContain('Not verified');
    fireEvent.click(screen.getByTestId('account-verify-email'));
    await waitFor(() => expect(lk.openAccountPage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('account-email-unverified').textContent).toContain('Finish in your browser.'));
  });

  it('picks up the verified state when the window regains focus', async () => {
    show(false);
    lk.getSession.mockResolvedValue({ userId: 'u1', email: 'a@b.com', emailVerified: true });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(screen.getByTestId('account-email-verified')).toBeTruthy());
    expect(screen.queryByTestId('account-verify-email')).toBeNull();
  });
});
