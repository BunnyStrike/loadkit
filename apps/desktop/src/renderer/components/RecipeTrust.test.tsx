import { fireEvent, render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { expect, it, vi } from 'vitest';
import type { RecipeEntry } from '@shared/types';
import { fixCount } from '../lib/gameHelp';
import { needsPress, prepareRecipesForLaunch } from '../lib/prelaunch';
import { installLoadkit } from '../test-utils/loadkit';
import { FixesTab } from './game-details/FixesTab';
import { SendDraft, TrustNote } from './RecipeTrust';

init({ debug: false, visualDebug: false });
const recipe = (id: string, over: Partial<RecipeEntry> = {}): RecipeEntry =>
  ({ id, title: id, category: 'fix', riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [], ...over });
const recipes = [recipe('a', { trust: 'official' }), recipe('b', { trust: 'verified' }), recipe('c', { trust: 'unverified' }), recipe('d', { automaticApply: false })];

it('shows a level on every recipe in the list', () => {
  const entry = { installed: { appId: '1', name: 'G', installDir: '/g', store: 'manual' as const }, game: null, applicableRecipes: recipes };
  render(<FixesTab entry={entry} ctx={{ installDir: '/g', gameKey: 'manual:1' }} onOpenRecipe={vi.fn()} status={{}} />);
  for (const label of ['Official', 'Verified', 'Unverified', 'Level unknown']) expect(screen.getByText(label)).toBeTruthy();
  expect(fixCount(entry)).toBe(3);
});

it('warns about an unverified recipe and not about the others', () => {
  const { rerender } = render(<TrustNote recipe={recipes[2]} />);
  expect(screen.getByRole('alert').textContent).toMatch(/has not checked or signed/);
  rerender(<TrustNote recipe={recipes[0]} />);
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(<TrustNote recipe={recipe('e')} />);
  expect(screen.getByText('Unsigned catalog')).toBeTruthy(); // never "signed by Loadkit"
});

it('never applies or asks about an unverified recipe when a game starts', async () => {
  const status = vi.fn(), apply = vi.fn();
  expect(await prepareRecipesForLaunch([recipes[2]], { gameKey: 'g', installDir: '/g', status, apply })).toEqual({ pending: [], failures: [] });
  expect(status).not.toHaveBeenCalled();
});

it('sends a draft once on a press and says what went wrong', async () => {
  const sendRecipeDraft = vi.fn().mockResolvedValueOnce({ ok: false, error: 'no-invite' }).mockResolvedValue({ ok: true });
  installLoadkit({ sendRecipeDraft });
  render(<SendDraft recipeId="draft:x" />);
  expect(sendRecipeDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/invite\.txt/);
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('button', { name: 'Sent for review' }))).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(sendRecipeDraft).toHaveBeenCalledTimes(2);
});

it('knows when the rest of a recipe waits for a person', () => {
  const [official, , draft, unknown] = recipes, applied = { canRevert: true };
  expect(needsPress(official, { canRevert: false })).toBe(false);
  expect(needsPress(draft, applied)).toBe(true);
  expect(needsPress(unknown, { canRevert: false })).toBe(true);
  expect(needsPress(unknown, applied)).toBe(false);
  expect(needsPress(unknown, { ...applied, startedAutomatically: true })).toBe(true);
});
