import { act, fireEvent, render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { expect, it, vi } from 'vitest';
import { GameStorage } from './GameStorage';
import type { GameStorageApi, GameStorageState } from '@shared/game-storage';
init({ debug: false });
const state: GameStorageState = {
  remembered: true,
  selected: { id: 'card', label: 'Saved game folder', path: '/media/Card/Games/Loadkit', freeBytes: null, status: 'missing' },
  choices: [{ id: 'home', label: 'Home folder', path: '/home/user/Games/Loadkit', freeBytes: 1024 ** 3, status: 'available' }],
};
function setup(api: GameStorageApi) {
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { gameStorage: api } });
  return render(<GameStorage />);
}
it('keeps a missing saved card visible and changes only after an explicit choice', async () => {
  const api = { get: vi.fn(async () => state), select: vi.fn(async () => ({ ...state, selected: state.choices[0] })), browse: vi.fn(async () => state) };
  setup(api);
  expect(await screen.findByText(/This drive is disconnected/)).toBeInTheDocument();
  expect(screen.getByText(state.selected.path)).toBeInTheDocument();
  expect(api.select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Use Home folder/ }));
  expect(await screen.findByText('/home/user/Games/Loadkit')).toBeInTheDocument();
  expect(api.select).toHaveBeenCalledWith('home');
});
it('guards repeat folder selection and retains the old choice when the picker is canceled', async () => {
  let finish!: (value: GameStorageState) => void;
  const api = { get: vi.fn(async () => state), select: vi.fn(async () => state), browse: vi.fn(() => new Promise<GameStorageState>(resolve => { finish = resolve; })) };
  setup(api);
  await screen.findByText(state.selected.path);
  const button = screen.getByRole('button', { name: 'Choose folder…' });
  fireEvent.click(button); fireEvent.click(button);
  expect(api.browse).toHaveBeenCalledTimes(1);
  await act(async () => finish(state));
  expect(screen.getByText(state.selected.path)).toBeInTheDocument();
  expect(button).toHaveAttribute('aria-disabled', 'false');
});
it('keeps recovery controls when preferences cannot be read', async () => {
  setup({ get: vi.fn(async () => { throw new Error('bad preference'); }), select: vi.fn(async () => state), browse: vi.fn(async () => state) });
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Choose folder…' }));
  expect(await screen.findByText(state.selected.path)).toBeInTheDocument();
});
