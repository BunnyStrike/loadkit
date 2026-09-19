import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init, setFocus, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { LibraryGame, RecipeEntry } from '@shared/types';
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

const renderIt = (pending: RecipeEntry[], over: Partial<Parameters<typeof PreLaunch>[0]> = {}) => {
  const props = {
    entry, pending,
    onPlay: vi.fn(), onViewFixes: vi.fn(), onDismissed: vi.fn(),
    ...over,
  };
  render(<PreLaunch {...props} />);
  return props;
};

describe('PreLaunch', () => {
  it('names the game and the count, singular', () => {
    renderIt([recipe('a')]);
    expect(screen.getByText("Dead Space 2 has 1 fix you haven't applied.")).toBeTruthy();
  });

  it('pluralises correctly', () => {
    renderIt([recipe('a'), recipe('b')]);
    expect(screen.getByText("Dead Space 2 has 2 fixes you haven't applied.")).toBeTruthy();
  });

  it('lists the pending fixes by title', () => {
    renderIt([recipe('a', 'MarkerPatch'), recipe('b', 'Stop the stutter')]);
    expect(screen.getByText('• MarkerPatch')).toBeTruthy();
    expect(screen.getByText('• Stop the stutter')).toBeTruthy();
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
    render(<PreLaunch entry={entry} pending={[recipe('a')]} onPlay={vi.fn()} onViewFixes={vi.fn()} onDismissed={vi.fn()} />);
    expect(doesFocusableExist('pre-launch-root')).toBe(true);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('targets Play anyway with focus on mount', () => {
    renderIt([recipe('a')]);
    expect(vi.mocked(setFocus)).toHaveBeenCalledWith('pre-launch::play');
  });

  it('Play anyway calls onPlay and does NOT dismiss anything', () => {
    const props = renderIt([recipe('a')]);
    fireEvent.click(screen.getByText('Play anyway'));
    expect(props.onPlay).toHaveBeenCalledOnce();
    expect(readDismissed('steam:47780')).toEqual([]);
  });

  it('View fixes routes without dismissing', () => {
    const props = renderIt([recipe('a')]);
    fireEvent.click(screen.getByText('View fixes'));
    expect(props.onViewFixes).toHaveBeenCalledOnce();
    expect(readDismissed('steam:47780')).toEqual([]);
  });

  it('dismissing persists EVERY pending recipe id, then continues', () => {
    const props = renderIt([recipe('a'), recipe('b')]);
    fireEvent.click(screen.getByText(/Don't show this again for Dead Space 2/));
    expect(readDismissed('steam:47780').sort()).toEqual(['a', 'b']);
    // Dismissing must still let the user play — it is "stop asking", not "cancel".
    expect(props.onDismissed).toHaveBeenCalledOnce();
  });

  // The composite must match the tile and the apply journal, or a dismissal is recorded against
  // a game key nothing else will ever look up.
  it('keys dismissals by store:appId', () => {
    renderIt([recipe('a')]);
    fireEvent.click(screen.getByText(/Don't show this again/));
    expect(window.localStorage.getItem('loadkit:prelaunch-dismissed:steam:47780')).toBeTruthy();
  });

  it('adds to existing dismissals rather than replacing them', () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:steam:47780', JSON.stringify(['old']));
    renderIt([recipe('new')]);
    fireEvent.click(screen.getByText(/Don't show this again/));
    expect(readDismissed('steam:47780').sort()).toEqual(['new', 'old']);
  });

  it('still lets the user play when localStorage refuses the write', () => {
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const props = renderIt([recipe('a')]);
    expect(() => fireEvent.click(screen.getByText(/Don't show this again/))).not.toThrow();
    expect(props.onDismissed).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });
});
