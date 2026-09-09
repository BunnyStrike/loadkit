import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { Shelf } from './Shelf';
init({ debug: false });

const entries = [
  { id: 'a', name: 'Alpha', url: 'x', category: 'E', art: { 'cover-2:3': { url: 'c' } } },
  { id: 'b', name: 'Beta', url: 'x', category: 'E', art: { 'cover-2:3': { url: 'c' } } },
];

// jsdom gives every element scrollWidth/clientWidth of 0 — stub the track's geometry per-test so
// the "can this track scroll horizontally" branch in Shelf's wheel handler is exercisable, and
// replace `scrollBy` (jsdom's own is a no-op) with a spy so the CALL — not any resulting layout —
// is what gets asserted, matching the brief's "assert the calls, not the resulting scrollLeft".
function stubTrackGeometry(track: HTMLElement, { scrollWidth, clientWidth }: { scrollWidth: number; clientWidth: number }) {
  Object.defineProperty(track, 'scrollWidth', { value: scrollWidth, configurable: true });
  Object.defineProperty(track, 'clientWidth', { value: clientWidth, configurable: true });
  track.scrollBy = vi.fn();
}

describe('Shelf', () => {
  it('renders its title, a data-shelf-track, and a tile per entry', () => {
    const { container } = render(
      <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(screen.getByText('Recent')).toBeInTheDocument();
    expect(container.querySelector('[data-shelf-track]')).toBeTruthy();
    expect(container.querySelectorAll('[data-focusable="true"]').length).toBe(2);
  });
  it('renders nothing when empty', () => {
    const { container } = render(
      <Shelf title="Recent" entries={[]} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(container.querySelector('[data-shelf-track]')).toBeFalsy();
  });
  it('registers NO Norigin focusable when empty — a node-less focusable sits at (0,0) and steals D-pad focus', () => {
    // Measured on a Steam Machine (0.1.20 nav trail): UP from the first real tile landed on the
    // empty `shelf-recent`, an invisible container with no children, and focus was stuck there.
    render(<Shelf title="Recent" focusKey="shelf-recent" entries={[]} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(doesFocusableExist('shelf-recent')).toBe(false);
  });
  it('registers its focus key once it has entries', () => {
    render(<Shelf title="Recent" focusKey="shelf-with-items" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(doesFocusableExist('shelf-with-items')).toBe(true);
  });

  describe('wheel scrolling', () => {
    // Integration coverage for the real wiring — shelfWheel.test.ts only covers the pure axis
    // math, which can't see how the result is applied. This is what would have caught both: (1)
    // React's JSX `onWheel` registers passive, so a `preventDefault()` inside it is silently
    // ignored — the handler here is attached as a real, non-passive native listener instead, so
    // `defaultPrevented` on a real dispatched WheelEvent is the only way to prove that; (2) a bare
    // `scrollLeft +=` would inherit the track's `scroll-smooth` class (animated, ignores
    // prefers-reduced-motion) — asserting the exact `scrollBy({ left, behavior: 'auto' })` call
    // proves the explicit override is actually in place.
    it('translates a vertical wheel into scrollBy({ left, behavior: "auto" }) and cancels the page scroll', () => {
      const { container } = render(
        <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
      const track = container.querySelector('[data-shelf-track]') as HTMLElement;
      stubTrackGeometry(track, { scrollWidth: 500, clientWidth: 200 });

      const event = new WheelEvent('wheel', { deltaX: 0, deltaY: 120, bubbles: true, cancelable: true });
      track.dispatchEvent(event);

      expect(track.scrollBy).toHaveBeenCalledWith({ left: 120, behavior: 'auto' });
      expect(event.defaultPrevented).toBe(true);
    });

    it('leaves the event alone when the track has no horizontal overflow to scroll', () => {
      const { container } = render(
        <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
      const track = container.querySelector('[data-shelf-track]') as HTMLElement;
      stubTrackGeometry(track, { scrollWidth: 200, clientWidth: 200 });

      const event = new WheelEvent('wheel', { deltaX: 0, deltaY: 120, bubbles: true, cancelable: true });
      track.dispatchEvent(event);

      expect(track.scrollBy).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('leaves the event alone when the gesture is already mostly horizontal', () => {
      const { container } = render(
        <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
      const track = container.querySelector('[data-shelf-track]') as HTMLElement;
      stubTrackGeometry(track, { scrollWidth: 500, clientWidth: 200 });

      const event = new WheelEvent('wheel', { deltaX: 150, deltaY: 40, bubbles: true, cancelable: true });
      track.dispatchEvent(event);

      expect(track.scrollBy).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  });

  // A shelf's heading IS the category, so a pill on every tile repeating it was pure noise laid
  // over the art -- ten tiles under "ENTERTAINMENT" each wearing an "ENTERTAINMENT" badge.
  // Home's mixed shelves and search results still pass showCategory, which is where it earns
  // its space.
  it('does not repeat its own title as a badge on every tile', () => {
    const cat = [
      { id: 'a', name: 'Alpha', url: 'x', category: 'Entertainment', art: {} },
      { id: 'b', name: 'Beta', url: 'x', category: 'Entertainment', art: {} },
    ];
    render(<Shelf title="Entertainment" entries={cat} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    expect(screen.getAllByText('Entertainment')).toHaveLength(1);  // the heading, and nothing else
  });

  // The track is `overflow-x: auto`, and CSS computes `overflow-y` to `auto` whenever the other
  // axis is not `visible` — so it clips VERTICALLY even though nothing there scrolls that way.
  // The focus ring's `scale(1.055) translateY(-3px)` put ~10px of the focused tile above the
  // track's content box and it was sliced flat across the top, while `pb-2` happened to cover
  // the 4px it needed at the bottom. Padding gives the ring room; the equal negative margin
  // hands the space straight back so the shelf's spacing is unchanged.
  it('reserves room for the focus ring instead of slicing it off', () => {
    const { container } = render(
      <Shelf title="Recent" entries={entries} onSelect={() => {}} onFocusEntry={() => {}} favoriteIds={[]} />);
    const track = container.querySelector('[data-shelf-track]') as HTMLElement;
    expect(track.style.paddingBlock).toBe('var(--focus-bleed)');
    expect(track.style.marginBlock).toBe('calc(var(--focus-bleed) * -1)');
  });
});
