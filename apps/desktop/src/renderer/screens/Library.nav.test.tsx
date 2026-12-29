import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { init, getCurrentFocusKey, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { Library } from './Library';
import { TopBar } from '../components/TopBar';
import { nodelessFocusableKeys } from '../input/navTrace';

init({ debug: false });
const entries = [
  { id: 'netflix', name: 'Netflix', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
];

const focusedTile = () => document.querySelector('.is-focused[data-focusable="true"]');

describe('Library keyboard navigation (real Norigin focus graph)', () => {
  it('focuses a tile on mount, ArrowRight moves focus, and Enter opens the focused entry', async () => {
    const onOpen = vi.fn();
    render(<Library browse="apps" entries={entries} onOpen={onOpen} />);

    await waitFor(() => expect(focusedTile()).toBeTruthy());
    // The tile text includes the decorative CoverArt initials ("N") plus the name.
    await waitFor(() => expect(focusedTile()!.textContent).toContain('Netflix'));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await waitFor(() => expect(focusedTile()!.textContent).toContain('Spotify'));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'spotify' }));
  });

  // One decoder at a time: this is the test that fails if "each tile decides for itself" ever
  // stops being backed by Norigin's single global focus key — e.g. a regression that derives
  // `active` from hover, or from local state that can go stale across two tiles at once. It
  // asserts the invariant directly on the DOM (at most one <video data-testid="motion"> ever
  // mounted, anywhere in the grid), not just that the currently-focused tile happens to show one.
  it('never mounts more than one motion <video> across the grid, even as focus moves', async () => {
    // Two entries, one ArrowRight hop — matches the hop count already proven reliable above
    // (real Norigin direction resolution under jsdom's zero-size layout gets unreliable past
    // one hop across 3+ siblings; that's a test-environment limit, not a product concern).
    const motionEntries = [
      { id: 'netflix', name: 'Netflix', url: 'x', category: 'E',
        art: { 'cover-2:3': { url: 'c1', motionUrl: 'm1.webm' } } },
      { id: 'spotify', name: 'Spotify', url: 'x', category: 'E',
        art: { 'cover-2:3': { url: 'c2', motionUrl: 'm2.webm' } } },
    ];
    render(<Library browse="apps" entries={motionEntries} onOpen={() => {}} />);

    // Scoped to shelf tiles ([data-shelf-track]): the Apps tab's shelves are the only place
    // motion art can mount here. The invariant this test actually guards — Norigin's single
    // global current-focus-key meaning at most one TILE plays motion at a time — is scoped to
    // the shelf regardless.
    const videos = () => Array.from(document.querySelectorAll('[data-shelf-track] [data-testid="motion"]'));

    await waitFor(() => expect(videos()).toHaveLength(1));
    expect(videos()[0].querySelector('source')).toHaveAttribute('src', 'm1.webm');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await waitFor(() => {
      const vs = videos();
      expect(vs).toHaveLength(1);
      expect(vs[0].querySelector('source')).toHaveAttribute('src', 'm2.webm');
    });
  });

  // Cold start: the catalog is fetched async, so Library mounts with no entries. Focus must land
  // on a node that exists (not a ghost key, which leaves Norigin with no origin and every D-pad
  // press a no-op). Real focus system, no setFocus mock.
  it('a cold start with an empty catalog leaves focus on a mounted node', async () => {
    render(<>
      <TopBar route="library" onHome={() => {}} onGames={() => {}} onApps={() => {}} onGuides={() => {}}
        onSettings={() => {}} onAccount={() => {}} account={{ signedIn: false, initial: null }}
        search={{ value: '', onChange: () => {}, open: false, onOpenChange: () => {} }} />
      <Library entries={[]} loading onOpen={() => {}} />
    </>);
    await waitFor(() => expect(focusedTile()).toBeNull());
    const key = getCurrentFocusKey();
    await waitFor(() => expect(doesFocusableExist(key)).toBe(true));
    expect(key).toBe('topbar::settings');
    await waitFor(() => expect(document.querySelector('.is-focused')).toBeTruthy());
    expect(nodelessFocusableKeys()).toEqual([]);
  });
});
