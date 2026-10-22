import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { act } from '@testing-library/react';
import { DeveloperAddKey, ADDKEY_REJECT_FOCUS_KEY, ADDKEY_DONE_FOCUS_KEY } from './DeveloperAddKey';
import { mkApi, mkStatus } from './developer.test-utils';

init({ debug: false });

const pairing = { url: 'http://192.168.1.5:2223/', code: '123456' };
const key = { fingerprint: 'SHA256:zzz', type: 'ssh-ed25519', comment: 'me@laptop' };

describe('DeveloperAddKey', () => {
  it('shows the page address, a QR and the code, and never starts pairing itself', async () => {
    const api = mkApi();
    render(<DeveloperAddKey status={mkStatus({ pairing })} api={api} onDone={() => {}} />);
    expect(screen.getByTestId('developer-pairing-url').textContent).toBe('http://192.168.1.5:2223/');
    expect(screen.getByTestId('developer-pairing-code').textContent).toBe('123 456');
    expect((await screen.findByAltText('QR code to open the key page on your computer')).getAttribute('src')).toMatch(/^data:image/);
    expect(api.startPairing).not.toHaveBeenCalled();
  });

  it('a pending key shows type, comment, fingerprint; accept and reject answer main', async () => {
    const api = mkApi();
    const { rerender } = render(<DeveloperAddKey status={mkStatus({ pairing: { ...pairing, pendingKey: key } })} api={api} onDone={() => {}} />);
    const box = screen.getByTestId('developer-pending-key');
    for (const t of ['ssh-ed25519', 'me@laptop', 'SHA256:zzz']) expect(box.textContent).toContain(t);
    await waitFor(() => expect(getCurrentFocusKey()).toBe(ADDKEY_REJECT_FOCUS_KEY));
    fireEvent.click(screen.getByRole('button', { name: 'This is my key' }));
    expect(api.confirmPairedKey).toHaveBeenLastCalledWith(true);
    rerender(<DeveloperAddKey status={mkStatus({ pairing: { ...pairing, pendingKey: key } })} api={api} onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Not mine' }));
    expect(api.confirmPairedKey).toHaveBeenLastCalledWith(false);
  });

  it('leaving the screen calls stopPairing', () => {
    const api = mkApi();
    const { unmount } = render(<DeveloperAddKey status={mkStatus({ pairing })} api={api} onDone={() => {}} />);
    expect(api.stopPairing).not.toHaveBeenCalled();
    unmount();
    expect(api.stopPairing).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ reason: 'too-many-codes' as const }, 'Too many wrong codes. The page is closed.'],
    [{ reason: 'timeout' as const }, 'The page timed out.'],
    [{ reason: 'error' as const, error: 'Port 2223 is busy.' }, 'Port 2223 is busy.'],
  ])('says why the page closed (%o) with Try again, which is the only thing that restarts it', (pairingClosed, text) => {
    const api = mkApi();
    render(<DeveloperAddKey status={mkStatus({ pairingClosed })} api={api} onDone={() => {}} />);
    expect(screen.getByTestId('developer-pairing-closed').textContent).toBe(text);
    expect(api.startPairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(api.startPairing).toHaveBeenCalledTimes(1);
  });

  it('focus leaves the pending-key panel for Done when it unmounts without a press', async () => {
    const api = mkApi();
    const { rerender } = render(<DeveloperAddKey status={mkStatus({ pairing: { ...pairing, pendingKey: key } })} api={api} onDone={() => {}} />);
    await waitFor(() => expect(getCurrentFocusKey()).toBe(ADDKEY_REJECT_FOCUS_KEY));
    rerender(<DeveloperAddKey status={mkStatus({ pairingClosed: { reason: 'timeout' } })} api={api} onDone={() => {}} />);
    await waitFor(() => expect(getCurrentFocusKey()).toBe(ADDKEY_DONE_FOCUS_KEY));
  });

  it('Try again ends on Done once the page is back', async () => {
    const api = mkApi();
    const { rerender } = render(<DeveloperAddKey status={mkStatus({ pairingClosed: { reason: 'timeout' } })} api={api} onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    rerender(<DeveloperAddKey status={mkStatus({ pairing })} api={api} onDone={() => {}} />);
    await waitFor(() => expect(getCurrentFocusKey()).toBe(ADDKEY_DONE_FOCUS_KEY));
  });

  describe('pairing gone with no reason', () => {
    afterEach(() => vi.useRealTimers());
    it('says the page closed with Try again instead of waiting forever', () => {
      vi.useFakeTimers();
      render(<DeveloperAddKey status={mkStatus()} api={mkApi()} onDone={() => {}} />);
      expect(screen.getByText('Starting the page…')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(3100); });
      expect(screen.getByTestId('developer-pairing-closed').textContent).toBe('The page closed.');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });
    it('cancelled (e.g. access timed out) says the page closed', () => {
      render(<DeveloperAddKey status={mkStatus({ pairingClosed: { reason: 'cancelled' } })} api={mkApi()} onDone={() => {}} />);
      expect(screen.getByTestId('developer-pairing-closed').textContent).toBe('The page closed.');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });
  });

  it('a confirmed key says so with no Try again', () => {
    render(<DeveloperAddKey status={mkStatus({ pairingClosed: { reason: 'confirmed' } })} api={mkApi()} onDone={() => {}} />);
    expect(screen.getByText('Key added.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows the firewall note for the pairing page and folder problems', () => {
    render(<DeveloperAddKey status={mkStatus({ pairing: { ...pairing, firewallBlocked: true, firewallCommand: 'sudo ufw allow 2223/tcp' }, keyFolderProblems: [{ dir: '/home/deck', command: 'chmod go-w /home/deck' }] })}
      api={mkApi()} onDone={vi.fn()} />);
    expect(screen.getByText('Your firewall blocks developer access. Run this yourself to allow it:')).toBeTruthy();
    expect(screen.getByText('sudo ufw allow 2223/tcp')).toBeTruthy();
    expect(screen.getByText('Fix: chmod go-w /home/deck')).toBeTruthy();
  });
});
