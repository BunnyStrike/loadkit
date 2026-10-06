import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { PhoneSignIn } from './PhoneSignIn';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (url: string) => `data:image/png;qr,${url}`) } }));
init({ debug: false });

function stub(start: unknown) {
  (window as unknown as { loadkit: unknown }).loadkit = {
    startDeviceLogin: vi.fn().mockResolvedValue(start),
    pollDeviceLogin: vi.fn().mockResolvedValue({ status: 'pending', interval: 5 }),
    cancelDeviceLogin: vi.fn().mockResolvedValue(undefined),
  };
}

describe('PhoneSignIn', () => {
  beforeEach(() => stub({ userCode: 'WDJBMJHT', verificationUriComplete: 'https://x/device?user_code=WDJBMJHT',
    expiresAt: new Date(Date.now() + 600_000).toISOString(), interval: 5 }));

  it('renders the QR for the verification url, the caption and the formatted code', async () => {
    render(<PhoneSignIn onAuthed={() => {}} />);
    const img = await screen.findByAltText('QR code to sign in with your phone');
    expect(img.getAttribute('src')).toBe('data:image/png;qr,https://x/device?user_code=WDJBMJHT');
    expect(screen.getByText("Scan with your phone's camera")).toBeTruthy();
    expect(screen.getByTestId('phone-code').textContent).toBe('WDJB-MJHT');
  });

  it('shows unavailable with a retry when no code can be started', async () => {
    stub(null);
    render(<PhoneSignIn onAuthed={() => {}} />);
    expect(await screen.findByText('Phone sign-in unavailable')).toBeTruthy();
    fireEvent.click(screen.getByTestId('phone-retry'));
    await waitFor(() => expect(window.loadkit.startDeviceLogin).toHaveBeenCalledTimes(2));
  });
});
