import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { TabStrip } from './TabStrip';

init({ debug: false, visualDebug: false });

const TABS = [
  { id: 'fixes', label: 'Fixes & Mods' },
  { id: 'bench', label: 'Benchmark' },
];

describe('TabStrip', () => {
  it('renders one control per tab, with the active one marked for assistive tech', () => {
    render(<TabStrip tabs={TABS} active="fixes" onSelect={() => {}} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Fixes & Mods', 'Benchmark']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
  });

  it('reports the tab that was chosen', () => {
    const onSelect = vi.fn();
    render(<TabStrip tabs={TABS} active="fixes" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Benchmark' }));
    expect(onSelect).toHaveBeenCalledWith('bench');
  });

  // A strip of one is not a choice, it is a label — and a label that looks clickable is worse
  // than no strip. Most installed games have no catalog match, so the Benchmark tab is absent
  // and this is the COMMON case, not an edge case.
  it('renders nothing at all when there is only one tab', () => {
    const { container } = render(
      <TabStrip tabs={[TABS[0]]} active="fixes" onSelect={() => {}} />);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('renders nothing when there are no tabs', () => {
    const { container } = render(<TabStrip tabs={[]} active="fixes" onSelect={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  // Every tab is its own component so its useFocusable and its DOM element live and die
  // together. A hook that outlives its element is how this codebase produced 164 node-less
  // focusables and killed the D-pad in 0.1.23 — a row of tabs is exactly that shape.
  it('gives every tab a real focusable element', () => {
    const { container } = render(<TabStrip tabs={TABS} active="fixes" onSelect={() => {}} />);
    expect(container.querySelectorAll('[data-focusable="true"]')).toHaveLength(2);
  });

  it('marks the strip as a tablist so D-pad left/right reads as one row', () => {
    render(<TabStrip tabs={TABS} active="fixes" onSelect={() => {}} />);
    expect(screen.getByRole('tablist')).toBeTruthy();
  });

  // Pulled off a real Steam Machine, the tabs showed as `sn:focusable-item-1085` and `…1086`,
  // so confirming the strip was even being used meant INFERRING from geometry rather than
  // reading it. A named key makes the next trail say so outright.
  it('names each tab focusable when given a prefix, so a device trail is readable', () => {
    render(<TabStrip tabs={TABS} active="fixes" focusKeyPrefix="game-details::tab" onSelect={() => {}} />);
    // Norigin does not put the key on the DOM node, so ask Norigin itself.
    expect(doesFocusableExist('game-details::tab::fixes')).toBe(true);
    expect(doesFocusableExist('game-details::tab::bench')).toBe(true);
  });
});
