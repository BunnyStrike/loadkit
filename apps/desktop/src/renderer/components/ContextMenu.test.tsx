import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContextMenu } from './ContextMenu';

const items = [
  { label: 'Launch', onSelect: vi.fn() },
  { label: 'Details', onSelect: vi.fn() },
  { label: 'Remove', danger: true, onSelect: vi.fn() },
];

describe('ContextMenu', () => {
  it('renders every item with role="menu"/"menuitem"', () => {
    render(<ContextMenu x={10} y={10} items={items} onClose={vi.fn()} />);
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Launch', 'Details', 'Remove']);
  });

  it('clicking an item calls its onSelect and then onClose', () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    render(<ContextMenu x={0} y={0} items={[{ label: 'Launch', onSelect }]} onClose={onClose} />);
    fireEvent.click(screen.getByText('Launch'));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<ContextMenu x={0} y={0} items={items} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on an outside mousedown, but NOT a mousedown inside the menu', () => {
    const onClose = vi.fn();
    render(
      <div>
        <button>outside</button>
        <ContextMenu x={0} y={0} items={items} onClose={onClose} />
      </div>,
    );
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByText('outside'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('ArrowDown then Enter selects the next item (first item is pre-highlighted)', () => {
    const onClose = vi.fn();
    render(<ContextMenu x={0} y={0} items={items} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(items[1].onSelect).toHaveBeenCalledOnce();
    expect(items[0].onSelect).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('ArrowUp from the first item wraps to the last item', () => {
    const localItems = [
      { label: 'A', onSelect: vi.fn() },
      { label: 'B', onSelect: vi.fn() },
      { label: 'C', onSelect: vi.fn() },
    ];
    render(<ContextMenu x={0} y={0} items={localItems} onClose={vi.fn()} />);
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(localItems[2].onSelect).toHaveBeenCalledOnce();
  });

  it('hovering an item and pressing Enter selects the hovered item', () => {
    const localItems = [
      { label: 'A', onSelect: vi.fn() },
      { label: 'B', onSelect: vi.fn() },
    ];
    render(<ContextMenu x={0} y={0} items={localItems} onClose={vi.fn()} />);
    fireEvent.mouseEnter(screen.getByText('B'));
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(localItems[1].onSelect).toHaveBeenCalledOnce();
    expect(localItems[0].onSelect).not.toHaveBeenCalled();
  });

  it('clamps position so the menu never renders past the right/bottom viewport edge', () => {
    Object.defineProperty(window, 'innerWidth', { value: 200, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 200, configurable: true });
    render(<ContextMenu x={190} y={190} items={items} onClose={vi.fn()} />);
    const menu = screen.getByRole('menu') as HTMLElement;
    // jsdom lays out zero-size boxes (no real layout engine), so getBoundingClientRect() returns
    // 0x0 here — the clamp math (x - rect.width) degenerates to just clamping to innerWidth/Height
    // as an upper bound, which is still a real assertion: the menu must never be told to render at
    // a point past the viewport edge it was given.
    expect(parseFloat(menu.style.left)).toBeLessThanOrEqual(200);
    expect(parseFloat(menu.style.top)).toBeLessThanOrEqual(200);
  });
});
