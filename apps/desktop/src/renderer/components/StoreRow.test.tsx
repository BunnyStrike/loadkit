import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { StoreRow } from './StoreRow';

init({ debug: false, visualDebug: false });

function row(over: Partial<Parameters<typeof StoreRow>[0]> = {}) {
  const onPress = vi.fn();
  const remove = vi.fn();
  render(<StoreRow store="gog" label="GOG" focusKey="gog" statusLine="88 games" chip={{ tone: 'success', label: 'Connected' }}
    primary={{ label: 'Refresh GOG library', onPress }}
    actions={[{ id: 'change', label: 'Change GOG account', onPress: vi.fn(), detail: 'Sign in with a different account.' },
      { id: 'remove', label: 'Remove access', danger: true, onPress: remove, detail: 'Signs this device out.' }]}
    notes={['Last successful refresh: never']} {...over} />);
  return { onPress, remove };
}

describe('StoreRow', () => {
  it('shows the label, status line, one chip and the primary action', () => {
    const { onPress } = row();
    expect(screen.getByRole('heading', { name: 'GOG' })).toBeTruthy();
    expect(screen.getByText('88 games')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh GOG library' }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('opens a sheet listing every action with its detail; Back closes it and focus returns to the trigger', async () => {
    row();
    const more = screen.getByRole('button', { name: 'GOG options' });
    fireEvent.click(more);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change GOG account' })).toBeTruthy();
    expect(screen.getByText('Sign in with a different account.')).toBeTruthy();
    expect(screen.getByText('Signs this device out.')).toBeTruthy();
    expect(screen.getByText('Last successful refresh: never')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(more.className).toContain('is-focused'));
  });

  it('draws danger actions with the danger variant and runs them after closing the sheet', async () => {
    const { remove } = row();
    fireEvent.click(screen.getByRole('button', { name: 'GOG options' }));
    const danger = await screen.findByRole('button', { name: 'Remove access' });
    expect(danger.className).toContain('--rig-danger');
    expect(screen.getByRole('button', { name: 'Change GOG account' }).className).not.toContain('--rig-danger');
    fireEvent.click(danger);
    expect(remove).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('has no ⋯ when there is nothing behind it', () => {
    row({ actions: [] });
    expect(screen.queryByRole('button', { name: 'GOG options' })).toBeNull();
  });
});

describe('StoreRow when actions vanish', () => {
  it('closes the sheet and focuses a real control', async () => {
    const props = { store: 'gog' as const, label: 'GOG', focusKey: 'gog', statusLine: 's', chip: { tone: 'success' as const, label: 'Connected' },
      primary: { label: 'Refresh GOG library', onPress: vi.fn() } };
    const { rerender } = render(<StoreRow {...props} actions={[{ id: 'a', label: 'Change', onPress: vi.fn() }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'GOG options' }));
    await screen.findByRole('dialog');
    rerender(<StoreRow {...props} actions={[]} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh GOG library' }).className).toContain('is-focused'));
  });
});
