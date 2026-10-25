import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { STEAM_CHANGE_COPY, type SteamChangeResult } from '@shared/mods';
import { SteamChangeNotice } from './SteamChangeNotice';

vi.mock('@noriginmedia/norigin-spatial-navigation', () => ({
  useFocusable: () => ({ ref: { current: null }, focused: false, focusKey: 'test' }),
  setFocus: vi.fn(),
}));
vi.mock('../lib/useFocusScroll', () => ({ useFocusScroll: () => vi.fn() }));
vi.mock('../lib/useHoverFocus', () => ({ useHoverFocus: () => vi.fn() }));

const mods = (result: SteamChangeResult | null) => {
  const api = { steamChangeResult: vi.fn().mockResolvedValue(result), dismissSteamChangeResult: vi.fn().mockResolvedValue(undefined) };
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { mods: api } });
  return api;
};
beforeEach(() => vi.mocked(setFocus).mockClear());

it('shows the success copy as a status, and nothing is acknowledged until it is dismissed', async () => {
  const api = mods({ ok: true });
  render(<SteamChangeNotice onDismissed={vi.fn()} />);
  expect(await screen.findByRole('status')).toHaveTextContent(STEAM_CHANGE_COPY.success);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.dismissSteamChangeResult).not.toHaveBeenCalled();
});

it.each([
  [{ ok: false, reason: STEAM_CHANGE_COPY.failure }, STEAM_CHANGE_COPY.failure],
  [{ ok: false, reason: STEAM_CHANGE_COPY.unrestored('/home/deck/steam-changes/a.backup') }, STEAM_CHANGE_COPY.unrestored('/home/deck/steam-changes/a.backup')],
  [{ ok: false }, STEAM_CHANGE_COPY.failure],
])('shows a failure as an alert with its own words', async (result, copy) => {
  mods(result);
  render(<SteamChangeNotice onDismissed={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(copy);
});

it('is dismissed with a button that forgets the outcome and hands focus on', async () => {
  const api = mods({ ok: true });
  const onDismissed = vi.fn();
  render(<SteamChangeNotice onDismissed={onDismissed} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(api.dismissSteamChangeResult).toHaveBeenCalledOnce());
  expect(screen.queryByRole('status')).toBeNull();
  expect(onDismissed).toHaveBeenCalledOnce();
});

it('shows nothing when there is no outcome, or when the app has no mods bridge', async () => {
  mods(null);
  const { container } = render(<SteamChangeNotice onDismissed={vi.fn()} />);
  await waitFor(() => expect(window.loadkit.mods.steamChangeResult).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
  Object.defineProperty(window, 'loadkit', { configurable: true, value: {} });
  const bare = render(<SteamChangeNotice onDismissed={vi.fn()} />);
  expect(bare.container).toBeEmptyDOMElement();
});
