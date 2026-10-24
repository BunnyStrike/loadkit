import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { GameTabs, type GameTabDef } from './GameTabs';
import { dispatchTab, pushTabHandler } from '../input/tabHandlers';

init({ debug: false, visualDebug: false });

const tabs: GameTabDef[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'fixes', label: 'Fixes', count: 2 },
  { id: 'settings', label: 'Settings' },
];

describe('GameTabs', () => {
  it('marks the active tab with aria-current and shows counts', () => {
    render(<GameTabs tabs={tabs} active="fixes" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Fixes/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Overview' })).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('game-tab-count-fixes')).toHaveTextContent('2');
  });

  it('shows nothing for a single tab', () => {
    const { container } = render(<GameTabs tabs={[tabs[0]]} active="overview" onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a single-tab page leaves the bumpers to the top-level handler', () => {
    const top = vi.fn(); const onChange = vi.fn();
    const off = pushTabHandler(top, { base: true });
    render(<GameTabs tabs={[tabs[0]]} active="overview" onChange={onChange} />);
    dispatchTab(1);
    expect(top).toHaveBeenCalledWith(1);
    expect(onChange).not.toHaveBeenCalled();
    off();
  });

  it('presses switch tabs', () => {
    const onChange = vi.fn();
    render(<GameTabs tabs={tabs} active="overview" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onChange).toHaveBeenCalledWith('settings');
  });

  it('L1/R1 cycle with wrap-around', () => {
    const onChange = vi.fn();
    const { rerender } = render(<GameTabs tabs={tabs} active="overview" onChange={onChange} />);
    dispatchTab(1);
    expect(onChange).toHaveBeenLastCalledWith('fixes');
    dispatchTab(-1);
    expect(onChange).toHaveBeenLastCalledWith('settings');
    rerender(<GameTabs tabs={tabs} active="settings" onChange={onChange} />);
    dispatchTab(1);
    expect(onChange).toHaveBeenLastCalledWith('overview');
  });

  it('gives the bumpers back when it unmounts', () => {
    const onChange = vi.fn();
    const { unmount } = render(<GameTabs tabs={tabs} active="overview" onChange={onChange} />);
    unmount();
    dispatchTab(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
