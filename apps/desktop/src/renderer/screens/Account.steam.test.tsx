import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import QRCode from 'qrcode';
import { Account } from './Account';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { SteamLibraryState, SteamLinkStatus } from '@shared/steam';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,cXI=') } }));
init({ debug: false });
afterEach(() => { vi.useRealTimers(); });
const session = { userId: 'u1', email: 'owner@example.test' };
const state = (connected = false): SteamLibraryState => ({ configured: true, connection: connected ? {
  steamId: '76561198000000001', generation: 'g1', lastSyncedAt: '2026-09-10T10:00:00Z', status: 'ready',
} : null, games: [], source: 'live' });
function setup(connected = false) {
  const link = { id: 'attempt1', url: 'https://catalog.example/steam/connect?cap=opaque', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const steam = {
    getLibrary: vi.fn(async () => state(connected)), startLink: vi.fn(async () => link),
    getLink: vi.fn(async (): Promise<SteamLinkStatus> => ({ ...link, status: 'verified', steamId: '76561198000000002' })),
    confirmLink: vi.fn(async () => ({ ...state(true), connection: { ...state(true).connection!, steamId: '76561198000000002' } })),
    cancelLink: vi.fn(async () => {}), refresh: vi.fn(async () => state(true)), disconnect: vi.fn(async () => {}),
  };
  (window as any).loadkit = { accountSync: { get: vi.fn(async () => ({ steam: true, gog: true })), set: vi.fn() }, steam, signOut: vi.fn(async () => {}) };
  return { steam, link };
}
function show(mode: 'desktop' | 'big-picture' = 'desktop') {
  return render(<Account session={session} onBack={vi.fn()} onSignedOut={vi.fn()} mode={mode} />);
}


/** Press an action that lives in a store's "⋯" sheet. */
async function inSheet(store: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: `${store} options` }));
  fireEvent.click(await screen.findByRole('button', { name: action }));
}

describe('Steam account flow with real Norigin controls', () => {
  it('opens the browser, waits for verification and connects only after explicit confirmation', async () => {
    const { steam } = setup();
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Steam' }));
    const confirm = await screen.findByRole('button', { name: 'Confirm Steam account' });
    expect(steam.startLink).toHaveBeenCalledWith(true);
    expect(steam.confirmLink).not.toHaveBeenCalled();
    await waitFor(() => expect(confirm).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
    fireEvent.click(confirm);
    await waitFor(() => expect(steam.confirmLink).toHaveBeenCalledWith('attempt1', false));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh library' })).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
    await inSheet('Steam', 'Disconnect Steam');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Steam' })).toHaveClass('is-focused'));
    expect(steam.disconnect).toHaveBeenCalledOnce();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('requires an explicit replace action for an existing Steam connection', async () => {
    const { steam } = setup(true);
    show();
    await inSheet('Steam', 'Change Steam account');
    const replace = await screen.findByRole('button', { name: 'Replace Steam account' });
    expect(screen.getByText(/Replace Steam account 76561198000000001/)).toBeInTheDocument();
    expect(steam.confirmLink).not.toHaveBeenCalled();
    fireEvent.click(replace);
    await waitFor(() => expect(steam.confirmLink).toHaveBeenCalledWith('attempt1', true));
  });

  it('uses the same link as a QR in big-picture mode and restores focus on cancel', async () => {
    const { steam, link } = setup();
    steam.getLink.mockResolvedValue({ ...link, status: 'pending' });
    show('big-picture');
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Steam' }));
    expect(await screen.findByAltText('QR code to connect Steam')).toBeInTheDocument();
    expect(steam.startLink).toHaveBeenCalledWith(false);
    expect(QRCode.toDataURL).toHaveBeenCalledWith(link.url, expect.objectContaining({ width: 320 }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass('is-focused'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Steam' })).toHaveClass('is-focused'));
    expect(steam.cancelLink).toHaveBeenCalledWith(link.id);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('stops polling expired links and cancels the active attempt on leaving Account', async () => {
    const { steam, link } = setup();
    steam.getLink.mockResolvedValue({ ...link, status: 'pending' });
    const { unmount } = show();
    await screen.findByRole('button', { name: 'Connect Steam' });
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect Steam' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000); });
    expect(screen.getByText(/link has expired/)).toBeInTheDocument();
    const count = steam.getLink.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(steam.getLink).toHaveBeenCalledTimes(count);
    expect(nodelessFocusableKeys()).toEqual([]);
    unmount();
    expect(steam.cancelLink).toHaveBeenCalledWith(link.id);
  });

  it('labels saved and unavailable libraries and keeps retry and disconnect available', async () => {
    const { steam } = setup(true);
    steam.getLibrary.mockResolvedValue({ ...state(true), source: 'cache', connection: { ...state(true).connection!, status: 'unavailable' } });
    show();
    expect(await screen.findByText(/Showing a saved library/)).toBeInTheDocument();
    expect(screen.getByText(/Steam did not expose a current library/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh library' }));
    await waitFor(() => expect(steam.refresh).toHaveBeenCalledOnce());
  });

  it('never displays an old account response after switching Loadkit users', async () => {
    const { steam } = setup(true);
    let finish!: (value: SteamLibraryState) => void;
    steam.getLibrary.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = show();
    steam.getLibrary.mockResolvedValue(state(false));
    view.rerender(<Account session={{ ...session, userId: 'u2' }} onBack={vi.fn()} onSignedOut={vi.fn()} />);
    await screen.findByRole('button', { name: 'Connect Steam' });
    await act(async () => { finish(state(true)); });
    expect(screen.queryByText(/Connected Steam account/)).not.toBeInTheDocument();
  });

  it('treats unavailable configured:false as a failed check and retries with real focus', async () => {
    const { steam } = setup();
    steam.getLibrary.mockResolvedValueOnce({ configured: false, connection: null, games: [], source: 'unavailable' });
    show();
    const retry = await screen.findByRole('button', { name: 'Retry connection check' });
    expect(screen.getByText(/Could not check your Steam connection/)).toBeInTheDocument();
    expect(screen.queryByText(/not available yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Steam did not expose a current library/)).not.toBeInTheDocument();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Steam' })).toHaveClass('is-focused'));
    expect(steam.getLibrary).toHaveBeenCalledTimes(2);
    expect(steam.refresh).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry connection check' })).not.toBeInTheDocument();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('reserves missing-configuration copy for a live response and keeps a focus target after retry', async () => {
    const { steam } = setup();
    steam.getLibrary.mockResolvedValueOnce({ configured: false, connection: null, games: [], source: 'unavailable' });
    steam.getLibrary.mockResolvedValue({ configured: false, connection: null, games: [], source: 'live' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry connection check' }));
    expect(await screen.findByText(/not available yet/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('drops connected identity on disconnect and ignores a late refresh after an account switch', async () => {
    const { steam } = setup(true);
    const view = show();
    await inSheet('Steam', 'Disconnect Steam');
    await screen.findByRole('button', { name: 'Connect Steam' });
    expect(screen.queryByText(/Connected Steam account/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Last successful refresh/)).not.toBeInTheDocument();
    view.unmount();
    steam.getLibrary.mockResolvedValue(state(true));
    let finish!: (value: SteamLibraryState) => void;
    steam.refresh.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const next = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh library' }));
    steam.getLibrary.mockResolvedValue(state(false));
    next.rerender(<Account session={{ ...session, userId: 'u2' }} onBack={vi.fn()} onSignedOut={vi.fn()} />);
    await screen.findByRole('button', { name: 'Connect Steam' });
    await act(async () => { finish(state(true)); });
    expect(screen.queryByText(/Connected Steam account/)).not.toBeInTheDocument();
  });

});
