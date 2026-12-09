import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getCurrentFocusKey, init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { createStore, Provider } from 'jotai';
import { manualModeAtom } from '../input/inputMode';
import { TopBar } from './TopBar';
import { DEVELOPER_BADGE_FOCUS_KEY } from './DeveloperBadge';
import { mkStatus } from './settings/developer.test-utils';

init({ debug: false });

const noop = () => {};
const nav = { onHome: noop, onGames: noop, onApps: noop, onGuides: noop, onSettings: noop, onAccount: noop, account: { signedIn: false, initial: null } };

describe('TopBar', () => {
  it('renders the search box only when the route gives it one', () => {
    const { rerender } = render(<TopBar route="settings" {...nav} />);
    expect(screen.queryByPlaceholderText('Search')).toBeNull();

    rerender(<TopBar route="library" search={{ value: '', onChange: noop, open: true, onOpenChange: noop }} {...nav} />);
    expect(screen.getByPlaceholderText('Search')).toBeTruthy();
  });

  it('reports typing to the owner of the query', () => {
    const onChange = vi.fn();
    render(<TopBar route="library" search={{ value: '', onChange, open: true, onOpenChange: noop }} {...nav} />);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'net' } });
    expect(onChange).toHaveBeenCalledWith('net');
  });

  // The reported hardware bug: focusing the search field opened Loadkit's own on-screen
  // keyboard, which renders with `isFocusBoundary: true` — so a D-pad press down from the nav
  // landed in search, popped a keyboard, and focus was then LOCKED inside it. SteamOS already
  // provides a keyboard for whatever field has focus; ours must not appear here.
  it('does not open an on-screen keyboard when the search field is focused', () => {
    render(<TopBar route="library" search={{ value: '', onChange: noop, open: true, onOpenChange: noop }} {...nav} />);
    fireEvent.focus(screen.getByPlaceholderText('Search'));
    // VirtualKeyboard's unmistakable key.
    expect(screen.queryByLabelText('Backspace')).toBeNull();
  });
});

describe('TopBar — magnifier', () => {
  function Stateful() {
    const [open, setOpen] = useState(false);
    return <TopBar route="library" {...nav} search={{ value: '', onChange: noop, open, onOpenChange: setOpen }} />;
  }
  // The field also autoFocuses its <input>, so document.activeElement alone would pass even if
  // the Norigin key were left on the now-unmounted magnifier (a ghost key: every D-pad press
  // no-ops). Assert Norigin's own focus key both ways.
  it('moves Norigin focus into the field, and back to the magnifier when Escape closes it', async () => {
    render(<Stateful />);
    setFocus('topbar::search');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('library-search'));
    fireEvent.keyDown(screen.getByPlaceholderText('Search'), { key: 'Escape' });
    await waitFor(() => expect(getCurrentFocusKey()).toBe('topbar::search'));
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
  });
});

describe('TopBar — Settings button', () => {
  it('is accented on the settings route, like the tab and Account buttons, and muted elsewhere', () => {
    const { rerender } = render(<TopBar route="settings" {...nav} />);
    const gear = screen.getByRole('button', { name: 'Settings' });
    expect(gear.className).toContain('text-accent');
    expect(gear.className).not.toContain('text-muted');

    rerender(<TopBar route="library" {...nav} />);
    expect(screen.getByRole('button', { name: 'Settings' }).className).toContain('text-muted');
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
});

describe('TopBar — redesigned chrome', () => {
  it('shows Home / Games / Apps / Guides tabs and never the word Library', () => {
    render(<TopBar route="library" {...nav} />);
    for (const name of ['Home', 'Games', 'Apps', 'Guides']) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.queryByText(/library/i)).toBeNull();
  });

  it('Settings is an icon button with an accessible name; Account reads Sign in when signed out', () => {
    render(<TopBar route="library" {...nav} />);
    expect(screen.getByRole('button', { name: 'Settings' }).textContent).toBe('');
    expect(screen.getByRole('button', { name: /sign in/i })).toBeTruthy();
  });

  it('Account shows the initial and "Account" when signed in', () => {
    render(<TopBar route="library" {...nav} account={{ signedIn: true, initial: 'J' }} />);
    const b = screen.getByRole('button', { name: /account/i });
    expect(b.textContent).toContain('J');
  });

  it('collapsed search is a magnifier button that asks to open', () => {
    const onOpenChange = vi.fn();
    render(<TopBar route="games" {...nav} search={{ value: '', onChange: noop, open: false, onOpenChange }} />);
    expect(screen.queryByPlaceholderText('Search')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('a search with text stays open even if asked to collapse', () => {
    render(<TopBar route="games" {...nav} search={{ value: 'dead', onChange: noop, open: false, onOpenChange: noop }} />);
    expect(screen.getByPlaceholderText('Search')).toBeTruthy();
  });

  it('Escape in an empty search field asks to close it', () => {
    const onOpenChange = vi.fn();
    render(<TopBar route="games" {...nav} search={{ value: '', onChange: noop, open: true, onOpenChange }} />);
    fireEvent.keyDown(screen.getByPlaceholderText('Search'), { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('Escape in a non-empty search field does not close it', () => {
    const onOpenChange = vi.fn();
    render(<TopBar route="games" {...nav} search={{ value: 'x', onChange: noop, open: true, onOpenChange }} />);
    fireEvent.keyDown(screen.getByPlaceholderText('Search'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('handheld: tabs become pills between bumper glyphs, and there is no magnifier', () => {
    const store = createStore();
    store.set(manualModeAtom, 'handheld');
    render(<Provider store={store}><TopBar route="library" {...nav} family="xbox"
      search={{ value: '', onChange: noop, open: false, onOpenChange: noop }} /></Provider>);
    expect(screen.getByText('LB')).toBeTruthy();
    expect(screen.getByText('RB')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });
});

describe('TopBar — Downloads', () => {
  it('shows an active dot only while something is downloading', () => {
    const { rerender } = render(<TopBar route="library" {...nav} onDownloads={noop} />);
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
    expect(screen.queryByTestId('active-dot')).toBeNull();
    rerender(<TopBar route="library" {...nav} onDownloads={noop} downloadsActive />);
    expect(screen.getByTestId('active-dot')).toBeTruthy();
  });
  it('opens the page', () => {
    const onDownloads = vi.fn();
    render(<TopBar route="library" {...nav} onDownloads={onDownloads} />);
    fireEvent.click(screen.getByRole('button', { name: 'Downloads' }));
    expect(onDownloads).toHaveBeenCalledOnce();
  });
});

const on = (mins: number, over = {}) => mkStatus({ access: { on: true, user: 'deck', port: 2222, endsAt: Date.now() + mins * 60_000 - 1000, ...over } });

describe('Developer badge in the TopBar', () => {
  it('is absent without the prop (non-Linux)', () => {
    render(<TopBar route="library" {...nav} />);
    expect(screen.queryByTestId('developer-badge')).toBeNull();
  });
  it('is absent when developer mode, access and DevTools are all off', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: mkStatus({ unlocked: false }), onPress: noop }} />);
    expect(screen.queryByTestId('developer-badge')).toBeNull();
  });
  it('says developer mode is on while it is on with nothing else live', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: mkStatus(), onPress: noop }} />);
    expect(screen.getByTestId('developer-badge').textContent).toBe('Developer mode on');
  });
  it('shows the minutes left while access is on', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: on(42), onPress: noop }} />);
    expect(screen.getByTestId('developer-badge').textContent).toBe('Developer access on · 42 min');
  });
  it('shows no minutes for a stuck unit', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: on(0, { endsAt: Date.now(), error: 'stuck' }), onPress: noop }} />);
    expect(screen.getByTestId('developer-badge').textContent).toBe('Developer access on');
  });
  it('shows DevTools on when only DevTools is live', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: mkStatus({ devtools: { enabled: true, live: true } }), onPress: noop }} />);
    expect(screen.getByTestId('developer-badge').textContent).toBe('DevTools on');
  });
  it('registers no focusable while hidden', () => {
    render(<TopBar route="library" {...nav} developerBadge={{ status: mkStatus({ unlocked: false }), onPress: noop }} />);
    setFocus(DEVELOPER_BADGE_FOCUS_KEY);
    expect(getCurrentFocusKey()).not.toBe(DEVELOPER_BADGE_FOCUS_KEY);
  });
  it('pressing it calls onPress', () => {
    const onPress = vi.fn();
    render(<TopBar route="library" {...nav} developerBadge={{ status: on(5), onPress }} />);
    fireEvent.click(screen.getByTestId('developer-badge'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
