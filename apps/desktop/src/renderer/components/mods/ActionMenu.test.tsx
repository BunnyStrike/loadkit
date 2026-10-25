import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getCurrentFocusKey, init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { ActionMenu } from './ActionMenu';

// The real navigation, with setFocus watched.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn(actual.setFocus) };
});
init({ debug: false, visualDebug: false });

const items = (onSelect = () => {}) => [{ id: 'a', label: 'First', onSelect }, { id: 'b', label: 'Second', onSelect }];

describe('ActionMenu', () => {
  it('opens onto its first action and hands the controller back to ••• after a choice', async () => {
    const onSelect = vi.fn();
    render(<ActionMenu focusKey="menu" items={items(onSelect)} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('menu::item::a'));
    fireEvent.click(screen.getByRole('button', { name: 'Second' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole('group', { name: 'More actions' })).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('menu'));
  });

  it('asks for the controller only while it is on screen: a menu that goes away takes its hand-offs with it', async () => {
    const { unmount } = render(<ActionMenu focusKey="menu" items={items()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('menu::item::a'));
    vi.mocked(setFocus).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'First' })); // schedules the hand-back to •••
    unmount(); // the page leaves in the same breath
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    expect(vi.mocked(setFocus)).not.toHaveBeenCalled();
  });

  it('closes when every action goes away, and is closed when they come back', () => {
    const { rerender } = render(<ActionMenu focusKey="menu" items={items()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('group', { name: 'More actions' })).toBeInTheDocument();
    rerender(<ActionMenu focusKey="menu" items={[]} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    rerender(<ActionMenu focusKey="menu" items={items()} />);
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: 'More actions' })).toBeNull();
  });
});
