import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { expect, it, vi } from 'vitest';
import { Account } from './Account';
import type { GogLibraryState } from '@shared/gog';
init({ debug: false });
const state = (connected = false): GogLibraryState => ({ available: true, source: 'cache', connection: connected ? { userId: '7', username: 'Fixture', status: 'ready', lastSyncedAt: '2026-09-11T10:00:00Z' } : null, games: connected ? [{ appId: '123', name: 'Fixture Game' }] : [] });
function setup(connected = false, extra: Partial<GogLibraryState> = {}) {
  const gog = { getLibrary: vi.fn(async () => ({...state(connected),...extra})), connect: vi.fn(async () => ({ id: 'candidate', username: 'New GOG', userId: '8', expiresAt: new Date(Date.now() + 60000).toISOString() })), confirm: vi.fn(async () => state(true)), cancel: vi.fn(async () => {}), refresh: vi.fn(async () => ({ ...state(true), ...extra, connection: { ...state(true).connection!, status: 'error' as const } })), disconnect: vi.fn(async () => {}), save: vi.fn(async () => ({...state(true),accountSync:'saved' as const})), disconnectEverywhere: vi.fn(async () => {}) };
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { accountSync: { get: vi.fn(async () => ({ steam: true, gog: true })), set: vi.fn() }, gog, signOut: vi.fn(async () => {}) } });
  const view = render(<Account session={{ userId: 'u1', email: 'fixture@example.test' }} onBack={vi.fn()} onSignedOut={vi.fn()} />);
  return { gog, ...view };
}

/** Press an action that lives in a store's "⋯" sheet. */
async function inSheet(store: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: `${store} options` }));
  fireEvent.click(await screen.findByRole('button', { name: action }));
}
it('requires account confirmation and returns focus to refresh after connection', async () => {
  const { gog } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GOG' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm GOG account' });
  expect(gog.confirm).not.toHaveBeenCalled();
  expect(screen.getByText(/New GOG/)).toBeInTheDocument();
  fireEvent.click(confirm);
  await waitFor(() => expect(gog.confirm).toHaveBeenCalledWith('candidate', false));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh GOG library' })).toHaveClass('is-focused'));
});
it('explicitly replaces an existing connection and preserves saved games after a refresh failure', async () => {
  const { gog } = setup(true);
  await inSheet('GOG', 'Change GOG account');
  fireEvent.click(await screen.findByRole('button', { name: 'Replace GOG account' }));
  await waitFor(() => expect(gog.confirm).toHaveBeenCalledWith('candidate', true));
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh GOG library' }));
  expect(await screen.findByText(/Could not refresh your GOG library/)).toBeInTheDocument();
  expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
});
it('removing device access retains the account library', async () => {
  const { gog } = setup(true);
  fireEvent.click(await screen.findByRole('button', { name: 'GOG options' }));
  await screen.findByRole('button', {name:'Remove access on this device'});
  gog.getLibrary.mockResolvedValue({...state(true),authorizedOnDevice:false,accountSync:'saved',source:'cloud'});
  fireEvent.click(screen.getByRole('button', { name: 'Remove access on this device' }));
  await screen.findByRole('button', {name:'Authorize GOG on this device'});
  expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
  expect(gog.disconnectEverywhere).not.toHaveBeenCalled();
  expect(gog.disconnect).toHaveBeenCalledOnce();
});
it('can cancel pending native sign-in and ignores its late completion', async () => {
  const { gog } = setup();
  let resolve!: (v: Awaited<ReturnType<typeof gog.connect>>) => void;
  gog.connect.mockImplementation(() => new Promise(r => { resolve = r; }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GOG' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel GOG sign-in' }));
  await act(async () => resolve({ id: 'late', username: 'Wrong', userId: '9', expiresAt: new Date().toISOString() }));
  expect(screen.queryByRole('button', { name: 'Confirm GOG account' })).not.toBeInTheDocument();
  expect(gog.cancel).toHaveBeenCalled();
});
it('leaving Account cancels an unfinished connection', async () => {
  const { gog, unmount } = setup();
  gog.connect.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GOG' }));
  unmount(); expect(gog.cancel).toHaveBeenCalled();
});

it('requires a separate confirmation before disconnecting every device', async () => {
  const {gog}=setup(true);
  await inSheet('GOG','Disconnect GOG everywhere…');
  expect(gog.disconnectEverywhere).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button',{name:'Keep GOG connected'}));
  expect(gog.disconnectEverywhere).not.toHaveBeenCalled();
  await inSheet('GOG','Disconnect GOG everywhere…');
  gog.getLibrary.mockResolvedValue(state(false));
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect GOG everywhere'}));
  await waitFor(()=>expect(gog.disconnectEverywhere).toHaveBeenCalledOnce());
  await screen.findByRole('button',{name:'Connect GOG'});
});
it('keeps the connection visible when global removal fails',async()=>{
  const {gog}=setup(true);gog.disconnectEverywhere.mockRejectedValue(new Error('offline'));
  await inSheet('GOG','Disconnect GOG everywhere…');
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect GOG everywhere'}));
  await screen.findByRole('alert');expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
});

it('explicitly saves an existing local connection without opening GOG sign-in',async()=>{
  const {gog}=setup(true,{accountSync:'local',authorizedOnDevice:true,canSaveToAccount:true});
  await inSheet('GOG','Save to Loadkit account');
  await waitFor(()=>expect(gog.save).toHaveBeenCalledOnce());expect(gog.connect).not.toHaveBeenCalled();
  await screen.findByText(/Saved to your Loadkit account/);
});
it('allows account library refresh without a usable device keychain',async()=>{
  const {gog}=setup(true,{available:false,accountSync:'saved',authorizedOnDevice:false,source:'cloud'});
  fireEvent.click(await screen.findByRole('button',{name:'Refresh GOG library'}));
  await waitFor(()=>expect(gog.refresh).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'GOG options' }));
  await screen.findByRole('button', { name: 'Close' });
  expect(screen.queryByRole('button',{name:'Remove access on this device'})).not.toBeInTheDocument();
});
