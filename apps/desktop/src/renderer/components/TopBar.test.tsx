import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { TopBar } from './TopBar';

init({ debug: false });

const noop = () => {};
const nav = { onHome: noop, onGames: noop, onSettings: noop, onAccount: noop };

describe('TopBar', () => {
  it('renders the search box only when the route gives it one', () => {
    const { rerender } = render(<TopBar route="settings" {...nav} />);
    expect(screen.queryByPlaceholderText('Search')).toBeNull();

    rerender(<TopBar route="library" search={{ value: '', onChange: noop }} {...nav} />);
    expect(screen.getByPlaceholderText('Search')).toBeTruthy();
  });

  it('reports typing to the owner of the query', () => {
    const onChange = vi.fn();
    render(<TopBar route="library" search={{ value: '', onChange }} {...nav} />);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'net' } });
    expect(onChange).toHaveBeenCalledWith('net');
  });

  // The reported hardware bug: focusing the search field opened Loadkit's own on-screen
  // keyboard, which renders with `isFocusBoundary: true` — so a D-pad press down from the nav
  // landed in search, popped a keyboard, and focus was then LOCKED inside it. SteamOS already
  // provides a keyboard for whatever field has focus; ours must not appear here.
  it('does not open an on-screen keyboard when the search field is focused', () => {
    render(<TopBar route="library" search={{ value: '', onChange: noop }} {...nav} />);
    fireEvent.focus(screen.getByPlaceholderText('Search'));
    // VirtualKeyboard's unmistakable key.
    expect(screen.queryByLabelText('Backspace')).toBeNull();
  });
});
