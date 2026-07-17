import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Account } from './Account';

init({ debug: false });

describe('Account', () => {
  beforeEach(() => {
    (window as unknown as { loadkit: unknown }).loadkit = { signOut: vi.fn().mockResolvedValue(undefined) };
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
