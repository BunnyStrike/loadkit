import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, setFocus, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { LibraryGame, RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { PreLaunch } from './PreLaunch';
import { readDismissed } from '../lib/prelaunch';

// setFocus is mocked (like Library.test.tsx / Account.test.tsx) so the "which key does mount
// target" assertion does not depend on jsdom's layout engine.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

init({ debug: false, visualDebug: false });

const recipe = (id: string, title = `Recipe ${id}`): RecipeEntry => ({
  id, title, category: 'fix', riskClass: 'standard',
  steps: [], appliesTo: [], provenance: [], verifiedOn: [],
});

const entry: LibraryGame = {
  installed: { appId: '47780', name: 'Dead Space 2', installDir: '/games/DS2', store: 'steam' },
  game: null,
  applicableRecipes: [],
};

beforeEach(() => { window.localStorage.clear(); vi.clearAllMocks(); });

const status = (automatable: boolean): RecipeApplyStatus => ({
  applied: false, installState: 'not-installed', removedSinceApplied: false, updatedUpstream: false, automatable,
});

const baseProps = () => ({
  entry,
  loadStatus: vi.fn(async (_recipe: RecipeEntry) => status(false)),
  applyRecipe: vi.fn(async () => ({ ok: true })),
  onLaunch: vi.fn(), onPlay: vi.fn(), onViewFixes: vi.fn(), onDismissed: vi.fn(), onDone: vi.fn(),
});

const renderIt = (pending: RecipeEntry[], over: Partial<ReturnType<typeof baseProps>> & { notice?: string } = {}) => {
  const props = { ...baseProps(), pending, ...over };
  render(<PreLaunch {...props} />);
  return props;
};

describe('PreLaunch', () => {
  it('is a wide sheet whose three actions sit in one row', () => {
    const { container } = render(<PreLaunch {...baseProps()} pending={[recipe('a')]} />);
    const root = container.firstElementChild!;
    expect(root.className).not.toContain('max-w-sm');
    expect(root.className).toContain('max-w-[60em]');
    const row = screen.getByTestId('pre-launch-actions');
    expect(row.className).toContain('flex');
    expect(row.className).toContain('flex-row');
    expect(row.className).not.toContain('flex-col');
  });

  it('marks the pending fixes as seen when shown', async () => {
    const { seenFixes } = await import('../lib/seenFixes');
    seenFixes.seed({ 'steam:other': ['seed'] });
    renderIt([recipe('a')]);
    expect(seenFixes.newFixes('steam:47780', ['a'], [])).toEqual([]);
  });

  it('names the game and the count, singular', () => {
    renderIt([recipe('a')]);
    expect(screen.getByText("1 fix for this game isn't applied yet.")).toBeTruthy();
  });

  it('pluralises correctly', () => {
    renderIt([recipe('a'), recipe('b')]);
    expect(screen.getByText("2 fixes for this game aren't applied yet.")).toBeTruthy();
  });

  it('lists the pending fixes by title', () => {
    renderIt([recipe('a', 'MarkerPatch'), recipe('b', 'Stop the stutter')]);
    expect(screen.getByText('MarkerPatch')).toBeTruthy();
    expect(screen.getByText('Stop the stutter')).toBeTruthy();
  });

  it('shows a non-blocking notice when an automatic fix failed before this prompt', () => {
    renderIt([recipe('a')], { notice: 'A fix could not be applied - the game can still launch.' });
    expect(screen.getByRole('status')).toHaveTextContent('the game can still launch');
  });

  // Never claim a count the list does not show.
  it('summarises the overflow rather than listing everything', () => {
    renderIt(['a', 'b', 'c', 'd', 'e'].map((id) => recipe(id)));
    expect(screen.getByText('and 2 more')).toBeTruthy();
  });

  // THE constraint. On a couch device the default action of a screen the user did not ask for
  // must be "carry on with what I pressed".
  it('registers a real, force-focusable root and nothing node-less, so a lost focus can recover here', () => {
    renderIt([recipe('a')]);
    expect(doesFocusableExist('pre-launch-root')).toBe(true);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('targets Play without with focus on mount', () => {
    renderIt([recipe('a')]);
    expect(vi.mocked(setFocus)).toHaveBeenCalledWith('pre-launch::play');
  });

  it('Play without calls onPlay and does NOT dismiss anything', () => {
    const props = renderIt([recipe('a')]);
    fireEvent.click(screen.getByText('Play without'));
    expect(props.onPlay).toHaveBeenCalledOnce();
    expect(readDismissed('steam:47780')).toEqual([]);
  });

  it('Details routes without dismissing', () => {
    const props = renderIt([recipe('a')]);
    fireEvent.click(screen.getByText('Details'));
    expect(props.onViewFixes).toHaveBeenCalledOnce();
    expect(readDismissed('steam:47780')).toEqual([]);
  });

  it('dismissing persists EVERY pending recipe id, then continues', () => {
    const props = renderIt([recipe('a'), recipe('b')]);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Play without'));
    expect(readDismissed('steam:47780').sort()).toEqual(['a', 'b']);
    // Dismissing must still let the user play — it is "stop asking", not "cancel".
    expect(props.onDismissed).toHaveBeenCalledOnce();
  });

  // The composite must match the tile and the apply journal, or a dismissal is recorded against
  // a game key nothing else will ever look up.
  it('keys dismissals by store:appId', () => {
    renderIt([recipe('a')]);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Play without'));
    expect(window.localStorage.getItem('loadkit:prelaunch-dismissed:steam:47780')).toBeTruthy();
  });

  it('adds to existing dismissals rather than replacing them', () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:steam:47780', JSON.stringify(['old']));
    renderIt([recipe('new')]);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Play without'));
    expect(readDismissed('steam:47780').sort()).toEqual(['new', 'old']);
  });

  it('still lets the user play when localStorage refuses the write', () => {
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const props = renderIt([recipe('a')]);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(() => fireEvent.click(screen.getByText('Play without'))).not.toThrow();
    expect(props.onDismissed).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('does not dismiss anything until the box is ticked and a play button is pressed', () => {
    renderIt([recipe('a')]);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(readDismissed('steam:47780')).toEqual([]);
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  });

  describe('Apply and play', () => {
    it('is absent, with Play without focused, when a fix cannot apply itself', async () => {
      const props = renderIt([recipe('a'), recipe('b')], { loadStatus: vi.fn(async (r: RecipeEntry) => status(r.id === 'a')) });
      await waitFor(() => expect(props.loadStatus).toHaveBeenCalledTimes(2));
      expect(screen.queryByText('Apply and play')).toBeNull();
      expect(vi.mocked(setFocus)).not.toHaveBeenCalledWith('pre-launch::apply');
      expect(vi.mocked(setFocus)).toHaveBeenCalledWith('pre-launch::play');
    });

    it('is absent when a status check fails', async () => {
      const props = renderIt([recipe('a')], { loadStatus: vi.fn(async () => { throw new Error('x'); }) });
      await waitFor(() => expect(props.loadStatus).toHaveBeenCalled());
      expect(screen.queryByText('Apply and play')).toBeNull();
    });

    it('renders and takes focus when every fix is automatable', async () => {
      renderIt([recipe('a')], { loadStatus: vi.fn(async () => status(true)) });
      expect(await screen.findByText('Apply and play')).toBeTruthy();
      await waitFor(() => expect(vi.mocked(setFocus)).toHaveBeenCalledWith('pre-launch::apply'));
    });

    it('ignores Escape while applying, so Back cannot abandon the apply', async () => {
      let release!: () => void;
      const applyRecipe = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { release = () => resolve({ ok: true }); }));
      const props = renderIt([recipe('a')], { loadStatus: vi.fn(async () => status(true)), applyRecipe });
      fireEvent.click(await screen.findByText('Apply and play'));
      await screen.findByText('Applying…');
      const bubbled = vi.fn();
      window.addEventListener('keydown', bubbled);
      fireEvent.keyDown(window, { key: 'Escape' });
      window.removeEventListener('keydown', bubbled);
      expect(bubbled).not.toHaveBeenCalled();
      release();
      await waitFor(() => expect(props.onLaunch).toHaveBeenCalledOnce());
    });

    it('does not launch if the screen is gone before the apply finishes', async () => {
      let release!: () => void;
      const applyRecipe = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { release = () => resolve({ ok: true }); }));
      const props = baseProps();
      const { unmount } = render(<PreLaunch {...props} pending={[recipe('a')]} loadStatus={vi.fn(async () => status(true))} applyRecipe={applyRecipe} />);
      fireEvent.click(await screen.findByText('Apply and play'));
      await waitFor(() => expect(applyRecipe).toHaveBeenCalled());
      unmount();
      release();
      await new Promise((r) => setTimeout(r, 0));
      expect(props.onLaunch).not.toHaveBeenCalled();
      expect(props.onDone).not.toHaveBeenCalled();
    });

    it('applies every fix, launches in place, and leaves when nothing failed', async () => {
      const props = renderIt([recipe('a'), recipe('b')], { loadStatus: vi.fn(async () => status(true)) });
      fireEvent.click(await screen.findByText('Apply and play'));
      await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
      expect(props.applyRecipe).toHaveBeenCalledTimes(2);
      expect(props.onLaunch).toHaveBeenCalledOnce();
      expect(props.onPlay).not.toHaveBeenCalled();
    });

    it('still launches when a fix fails and shows the failure as a notice', async () => {
      const props = renderIt([recipe('a', 'Skip intros')], {
        loadStatus: vi.fn(async () => status(true)),
        applyRecipe: vi.fn(async () => ({ ok: false, message: 'nope' })),
      });
      fireEvent.click(await screen.findByText('Apply and play'));
      expect(await screen.findByRole('status')).toHaveTextContent('Skip intros could not be applied');
      expect(props.onLaunch).toHaveBeenCalledOnce();
      expect(props.onDone).not.toHaveBeenCalled();
      await waitFor(() => expect(vi.mocked(setFocus)).toHaveBeenCalledWith('pre-launch::done'));
    });
  });

  describe('after Apply and play', () => {
    const failing = () => renderIt([recipe('a', 'Skip intros')], {
      loadStatus: vi.fn(async () => status(true)),
      applyRecipe: vi.fn(async () => ({ ok: false })),
    });
    it('X and Y do nothing once the game has started', async () => {
      const props = failing();
      fireEvent.click(await screen.findByText('Apply and play'));
      await screen.findByRole('status');
      fireEvent.keyDown(window, { key: 'x' });
      fireEvent.keyDown(window, { key: 'y' });
      expect(props.onPlay).not.toHaveBeenCalled();
      expect(props.onViewFixes).not.toHaveBeenCalled();
      expect(props.onLaunch).toHaveBeenCalledOnce();
    });
    it('a double press applies and launches once', async () => {
      const props = renderIt([recipe('a')], { loadStatus: vi.fn(async () => status(true)) });
      const button = await screen.findByText('Apply and play');
      fireEvent.click(button); fireEvent.click(button);
      await waitFor(() => expect(props.onDone).toHaveBeenCalled());
      expect(props.applyRecipe).toHaveBeenCalledTimes(1);
      expect(props.onLaunch).toHaveBeenCalledTimes(1);
    });
    it('persists the dismissal only after the fixes applied', async () => {
      const ok = renderIt([recipe('a')], { loadStatus: vi.fn(async () => status(true)) });
      fireEvent.click(await screen.findByRole('checkbox'));
      fireEvent.click(await screen.findByText('Apply and play'));
      await waitFor(() => expect(ok.onDone).toHaveBeenCalled());
      expect(readDismissed('steam:47780')).toEqual(['a']);
    });
    it('does not hide a recipe that failed to apply', async () => {
      failing();
      fireEvent.click(await screen.findByRole('checkbox'));
      fireEvent.click(await screen.findByText('Apply and play'));
      await screen.findByRole('status');
      expect(readDismissed('steam:47780')).toEqual([]);
    });
  });

  describe('controller intents', () => {
    it('X plays without', () => {
      const props = renderIt([recipe('a')]);
      fireEvent.keyDown(window, { key: 'x' });
      expect(props.onPlay).toHaveBeenCalledOnce();
    });
    it('Y opens Details', () => {
      const props = renderIt([recipe('a')]);
      fireEvent.keyDown(window, { key: 'y' });
      expect(props.onViewFixes).toHaveBeenCalledOnce();
    });
  });
});
