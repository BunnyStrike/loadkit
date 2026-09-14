import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { TopBar } from './TopBar';

init({ debug: false });

const noop = () => {};
const nav = { onHome: noop, onGames: noop, onGuides: noop, onSettings: noop, onAccount: noop };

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

describe('TopBar — the flag-gated Minecraft entry', () => {
  // The renderer gate must agree with the main-process one. With `minecraftTiles` off, main
  // never REGISTERS the loadkit:minecraft:* handlers, so a visible button would be a button
  // that always rejects. App passes `onMinecraft` only when useFlag('minecraftTiles') is true.
  it('renders no Minecraft entry when the flag is off (no handler passed)', () => {
    render(<TopBar route="library" {...nav} />);
    expect(screen.queryByRole('button', { name: /minecraft/i })).toBeNull();
  });

  it('renders the entry and routes to it when the flag is on', () => {
    const onMinecraft = vi.fn();
    render(<TopBar route="library" {...nav} onMinecraft={onMinecraft} />);
    fireEvent.click(screen.getByRole('button', { name: /minecraft/i }));
    expect(onMinecraft).toHaveBeenCalled();
  });

  // TopBar kept its OWN copy of the route->tab mapping (`route === 'games' || route ===
  // 'recipe'`) that had drifted from lib/tabs.ts's TAB_OF, which does map these two. So
  // opening a game's details un-highlighted the Games tab while the bumpers still treated it
  // as Games -- two answers to one question, from one component.
  it.each(['games', 'recipe', 'game-details', 'pre-launch'])(
    'highlights Games on route %s',
    (route) => {
      render(<TopBar route={route} {...nav} />);
      expect(screen.getByRole('button', { name: /games/i }).className).toContain('text-accent');
    },
  );

  // The active dot used to be rendered only when active, so a tab grew ~12px on selection and
  // shoved every sibling (and the update line) sideways. Reserving the space unconditionally
  // is the fix; this is what keeps it reserved.
  it('reserves the active indicator on inactive tabs so nothing reflows on selection', () => {
    render(<TopBar route="library" {...nav} />);
    const games = screen.getByRole('button', { name: /games/i });
    expect(games.querySelector('[data-nav-indicator]')).not.toBeNull();
  });

  it('gives Games and Minecraft different icons', () => {
    render(<TopBar route="library" onMinecraft={noop} {...nav} />);
    const iconOf = (name: RegExp) =>
      screen.getByRole('button', { name }).querySelector('svg')!.innerHTML;
    expect(iconOf(/^games$/i)).not.toBe(iconOf(/minecraft/i));
  });
});
