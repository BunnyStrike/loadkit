import { init } from '@noriginmedia/norigin-spatial-navigation';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { BattleNetLauncher } from './BattleNetLauncher';
init({ debug: false });
it('offers the official download when missing and rechecks before opening the launcher', async () => {
  const status = vi.fn().mockResolvedValueOnce({ supported: true, installed: false }).mockResolvedValue({ supported: true, installed: true });
  const open = vi.fn(async () => ({ ok: true }));
  const get = vi.fn();
  window.loadkit = { ...window.loadkit, battleNetStatus: status, openBattleNet: open, getBattleNet: get };
  render(<BattleNetLauncher />);
  fireEvent.click(await screen.findByRole('button', { name: 'Get Battle.net' }));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(get).not.toHaveBeenCalled();
});
it('opens the download page only after an explicit click', async () => {
  const get = vi.fn(async () => {});
  window.loadkit = { ...window.loadkit, battleNetStatus: async () => ({ supported: true, installed: false }), getBattleNet: get };
  render(<BattleNetLauncher />);
  const button = await screen.findByRole('button', { name: 'Get Battle.net' });
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(get).toHaveBeenCalledOnce());
});
