import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { RecipeRecovery } from './RecipeRecovery';
init({ debug: false, visualDebug: false });
it('removes actionable saved rows when a recovery-list refresh is denied', async () => {
  window.loadkit = { listRecipeRecovery: vi.fn().mockResolvedValueOnce([{ recipeId: 'old', appliedAt: 'date', recoveryNeeded: false }]).mockRejectedValue(new Error('account changed')), revertRecipe: vi.fn(async () => ({ ok: true })) } as never;
  render(<RecipeRecovery gameKey="gog:1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Restore saved changes' })); fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
  await screen.findByRole('alert'); expect(screen.queryByRole('button', { name: 'Restore saved changes' })).toBeNull();
});
it('a keyed game switch cannot keep another games restore button during a pending read', async () => {
  let resolve!: (value: never[]) => void;
  window.loadkit = { listRecipeRecovery: vi.fn().mockResolvedValueOnce([{ recipeId: 'old', appliedAt: 'date', recoveryNeeded: false }]).mockImplementation(() => new Promise(r => { resolve = r; })) } as never;
  const view = render(<RecipeRecovery key="steam:1" gameKey="steam:1" />);
  await screen.findByRole('button', { name: 'Restore saved changes' });
  view.rerender(<RecipeRecovery key="steam:2" gameKey="steam:2" />);
  expect(screen.queryByRole('button', { name: 'Restore saved changes' })).toBeNull();
  await act(async () => { resolve([]); });
  await waitFor(() => expect(window.loadkit.listRecipeRecovery).toHaveBeenLastCalledWith('steam:2'));
});

it('restoring saved changes keeps the recipe from applying itself again on the next Play', async () => {
  window.localStorage.clear();
  const revertRecipe = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  window.loadkit = { listRecipeRecovery: vi.fn(async () => [{ recipeId: 'old', appliedAt: 'date', recoveryNeeded: false }]), revertRecipe } as never;
  render(<RecipeRecovery gameKey="gog:1" />);
  const restore = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Restore saved changes' })); fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' })); };
  const key = 'loadkit:auto-apply-suppressed:gog:1';
  await restore(); await screen.findByRole('alert');
  expect(window.localStorage.getItem(key)).toBeNull();
  await restore();
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual(['old']));
});
