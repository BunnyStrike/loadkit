import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { expect, it, vi } from 'vitest';
import { Account } from './Account';
import type { EpicLibraryState } from '@shared/epic';
init({ debug: false });
const state = (connected = false): EpicLibraryState => ({
  available: true,
  source: 'cache',
  connection: connected
    ? {
        userId: '7',
        username: 'Fixture',
        status: 'ready',
        lastSyncedAt: '2026-09-11T10:00:00Z',
      }
    : null,
  games: connected ? [{ appId: '123', name: 'Fixture Game' }] : [],
});
function setup(connected = false, extra: Partial<EpicLibraryState> = {}) {
  const epic = {
    getLibrary: vi.fn(async () => ({ ...state(connected), ...extra })),
    connect: vi.fn(async () => ({
      id: 'candidate',
      username: 'New Epic',
      userId: '8',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    })),
    confirm: vi.fn(async () => state(true)),
    cancel: vi.fn(async () => {}),
    refresh: vi.fn(async () => ({
      ...state(true),
      ...extra,
      connection: { ...state(true).connection!, status: 'error' as const },
    })),
    disconnect: vi.fn(async () => {}),
    save: vi.fn(async () => ({
      ...state(true),
      accountSync: 'saved' as const,
    })),
    disconnectEverywhere: vi.fn(async () => {}),
  };
  Object.defineProperty(window, 'loadkit', {
    configurable: true,
    value: {
      accountSync: {
        get: vi.fn(async () => ({ steam: true, gog: true, epic: true })),
        set: vi.fn(),
      },
      epic,
      signOut: vi.fn(async () => {}),
    },
  });
  const view = render(
    <Account
      session={{ userId: 'u1', email: 'fixture@example.test' }}
      onBack={vi.fn()}
      onSignedOut={vi.fn()}
    />,
  );
  return { epic, ...view };
}

/** Press an action that lives in a store's "⋯" sheet. */
async function inSheet(store: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: `${store} options` }));
  fireEvent.click(await screen.findByRole('button', { name: action }));
}
it('requires account confirmation and returns focus to refresh after connection', async () => {
  const { epic } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Epic' }));
  const confirm = await screen.findByRole('button', {
    name: 'Confirm Epic account',
  });
  expect(epic.confirm).not.toHaveBeenCalled();
  expect(screen.getByText(/New Epic/)).toBeInTheDocument();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(epic.confirm).toHaveBeenCalledWith('candidate', false),
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh Epic library' }),
    ).toHaveClass('is-focused'),
  );
});
it('explicitly replaces an existing connection and preserves saved games after a refresh failure', async () => {
  const { epic } = setup(true);
  await inSheet('Epic', 'Change Epic account');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Replace Epic account' }),
  );
  await waitFor(() =>
    expect(epic.confirm).toHaveBeenCalledWith('candidate', true),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Refresh Epic library' }),
  );
  expect(
    await screen.findByText(/Could not refresh your Epic library/),
  ).toBeInTheDocument();
  expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
});
it('removing device access retains the account library', async () => {
  const { epic } = setup(true);
  fireEvent.click(await screen.findByRole('button', { name: 'Epic options' }));
  await screen.findByRole('button', { name: 'Remove access on this device' });
  epic.getLibrary.mockResolvedValue({
    ...state(true),
    authorizedOnDevice: false,
    accountSync: 'saved',
    source: 'cloud',
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Remove access on this device' }),
  );
  await screen.findByRole('button', { name: 'Authorize Epic on this device' });
  expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
  expect(epic.disconnectEverywhere).not.toHaveBeenCalled();
  expect(epic.disconnect).toHaveBeenCalledOnce();
});
it('can cancel pending native sign-in and ignores its late completion', async () => {
  const { epic } = setup();
  let resolve!: (v: Awaited<ReturnType<typeof epic.connect>>) => void;
  epic.connect.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Epic' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Cancel Epic sign-in' }),
  );
  await act(async () =>
    resolve({
      id: 'late',
      username: 'Wrong',
      userId: '9',
      expiresAt: new Date().toISOString(),
    }),
  );
  expect(
    screen.queryByRole('button', { name: 'Confirm Epic account' }),
  ).not.toBeInTheDocument();
  expect(epic.cancel).toHaveBeenCalled();
});
it('leaving Account cancels an unfinished connection', async () => {
  const { epic, unmount } = setup();
  epic.connect.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Epic' }));
  unmount();
  expect(epic.cancel).toHaveBeenCalled();
});

it('requires a separate confirmation before disconnecting every device', async () => {
  const { epic } = setup(true);
  await inSheet('Epic', 'Disconnect Epic everywhere…');
  expect(epic.disconnectEverywhere).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Keep Epic connected' }),
  );
  expect(epic.disconnectEverywhere).not.toHaveBeenCalled();
  await inSheet('Epic', 'Disconnect Epic everywhere…');
  epic.getLibrary.mockResolvedValue(state(false));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Disconnect Epic everywhere' }),
  );
  await waitFor(() => expect(epic.disconnectEverywhere).toHaveBeenCalledOnce());
  await screen.findByRole('button', { name: 'Connect Epic' });
});
it('keeps the connection visible when global removal fails', async () => {
  const { epic } = setup(true);
  epic.disconnectEverywhere.mockRejectedValue(new Error('offline'));
  await inSheet('Epic', 'Disconnect Epic everywhere…');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Disconnect Epic everywhere' }),
  );
  await screen.findByRole('alert');
  expect(screen.getByText(/1 owned games/)).toBeInTheDocument();
});

it('explicitly saves an existing local connection without opening Epic sign-in', async () => {
  const { epic } = setup(true, {
    accountSync: 'local',
    authorizedOnDevice: true,
    canSaveToAccount: true,
  });
  await inSheet('Epic', 'Save to Loadkit account');
  await waitFor(() => expect(epic.save).toHaveBeenCalledOnce());
  expect(epic.connect).not.toHaveBeenCalled();
  await screen.findByText(/Saved to your Loadkit account/);
});
it('allows account library refresh without a usable device keychain', async () => {
  const { epic } = setup(true, {
    available: false,
    accountSync: 'saved',
    authorizedOnDevice: false,
    source: 'cloud',
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Refresh Epic library' }),
  );
  await waitFor(() => expect(epic.refresh).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Epic options' }));
  await screen.findByRole('button', { name: 'Close' });
  expect(
    screen.queryByRole('button', { name: 'Remove access on this device' }),
  ).not.toBeInTheDocument();
});

it('shows import progress after confirmation and keeps importing when leaving Account', async () => {
  const { epic, unmount } = setup();
  let finish!: (value: EpicLibraryState) => void;
  epic.confirm.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Epic' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Epic account' }));
  await waitFor(() => expect(epic.confirm).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Confirm Epic account' })).toBeNull();
  expect(screen.getByText(/Importing your Epic library/)).toBeInTheDocument();
  unmount();
  expect(epic.cancel).not.toHaveBeenCalled();
  await act(async () => { finish(state(true)); });
});
