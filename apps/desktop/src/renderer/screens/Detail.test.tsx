import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Detail } from './Detail';

init({ debug: false });
const entry = { id: 'netflix', name: 'Netflix', url: 'x', coverUrl: 'c', category: 'Entertainment' };

describe('Detail', () => {
  it('shows the entry and renders the action buttons enabled', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} onBack={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Add to Steam' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Launch' })).toHaveProperty('disabled', false);
  });
  it('calls onBack from the Back button', () => {
    const onBack = vi.fn();
    render(<Detail entry={entry} onBack={onBack} />);
    screen.getByRole('button', { name: 'Back' }).click();
    expect(onBack).toHaveBeenCalledOnce();
  });
  it('shows Add to Steam and calls addToSteam, then shows the restart nudge', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(async () => ({ added: true, needsSteamRestart: true, warnings: [] })),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} onBack={() => {}} />);
    const btn = await screen.findByRole('button', { name: 'Add to Steam' });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    btn.click();
    await screen.findByText(/restart steam/i);
    expect((window as any).loadkit.addToSteam).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });

  it('Launch calls launchExternal', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false, addToSteam: vi.fn(), removeFromSteam: vi.fn(),
      launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={entry} onBack={() => {}} />);
    (await screen.findByRole('button', { name: 'Launch' })).click();
    expect((window as any).loadkit.launchExternal).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });
});
