import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Detail } from './Detail';

init({ debug: false });
const entry = { id: 'netflix', name: 'Netflix', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'Entertainment' };

describe('Detail', () => {
  it('shows the entry and renders the action buttons enabled', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Add to Steam' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Launch' })).toHaveProperty('disabled', false);
  });
  it('calls onBack from the Back button', () => {
    const onBack = vi.fn();
    render(<Detail entry={entry} platform="linux" onBack={onBack} />);
    screen.getByRole('button', { name: 'Back' }).click();
    expect(onBack).toHaveBeenCalledOnce();
  });
  it('shows Add to Steam and calls addToSteam, then shows the restart nudge', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(async () => ({ added: true, needsSteamRestart: true, warnings: [] })),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    const btn = await screen.findByRole('button', { name: 'Add to Steam' });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    btn.click();
    await screen.findByText(/restart steam/i);
    expect((window as any).loadkit.addToSteam).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });

  it('Launch calls launchExternal', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false, addToSteam: vi.fn(), removeFromSteam: vi.fn(),
      launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    (await screen.findByRole('button', { name: 'Launch' })).click();
    expect((window as any).loadkit.launchExternal).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });

  it('shows a friendly error note when addToSteam rejects, without crashing', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(async () => { throw new Error('NotImplementedError: Launch not implemented for platform: darwin (Linux only this slice)'); }),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    const btn = await screen.findByRole('button', { name: 'Add to Steam' });
    btn.click();
    await screen.findByText(/linux\/steam deck only for now/i);
    expect(screen.getByText('Netflix')).toBeTruthy();
  });

  it('disables Add to Steam and Launch, and shows a note, when Steam is not found', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: false, userCount: 0, chrome: 'n/a' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn(),
      installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    await screen.findByText(/steam not found/i);
    expect((screen.getByRole('button', { name: 'Add to Steam' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Launch' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('installable entry shows Install; installing shows progress; then Launch + Uninstall', async () => {
    let progressCb: ((p: any) => void) | null = null;
    const entry = { id: 'discord', name: 'Discord', url: '', art: { 'cover-2:3': { url: 'c' } }, category: 'Apps',
      sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }] };
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: false, userCount: 0, chrome: 'n/a' }),
      isAddedToSteam: async () => false,
      isInstalled: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
      installApp: vi.fn(async () => ({ ok: true })),
      uninstallApp: vi.fn(async () => {}),
      launchApp: vi.fn(),
      onInstallProgress: (cb: any) => { progressCb = cb; return () => {}; },
    };
    render(<Detail entry={entry as any} platform="linux" onBack={() => {}} />);
    const install = await screen.findByRole('button', { name: 'Install' });
    install.click();
    (progressCb as ((p: any) => void) | null)?.({ id: 'discord', phase: 'install', percent: 42 });
    await screen.findByText(/42%/);
    await screen.findByRole('button', { name: 'Launch' });
    expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
    expect((window as any).loadkit.installApp).toHaveBeenCalledWith(expect.objectContaining({ id: 'discord' }));
  });

  // --- the platform the player is actually on -------------------------------------------
  // Every test above renders with platform="linux". Before this, `Detail` hardcoded a
  // `s.platform === 'linux'` lookup, so a win32 or darwin tile fell through to the web-tile
  // branch: it offered "Add to Steam" and described itself as a browser shortcut. 466 tests
  // passed because not one of them rendered a non-Linux source.

  const wingetEntry = {
    id: 'prism', name: 'Prism Launcher', url: '', art: {}, category: 'Games',
    sources: [{ platform: 'win32', runnerType: 'winget', installSource: 'Publisher.Package', launchTarget: 'C:/p.exe' }],
  };
  const brewEntry = {
    id: 'prism', name: 'Prism Launcher', url: '', art: {}, category: 'Games',
    sources: [{ platform: 'darwin', runnerType: 'brew', installSource: 'prismlauncher', launchTarget: 'Prism Launcher' }],
  };
  const installerApi = () => ({
    getSteamStatus: async () => ({ steamInstalled: false, userCount: 0, chrome: 'n/a' }),
    isAddedToSteam: async () => false,
    isInstalled: vi.fn().mockResolvedValue(false),
    installApp: vi.fn(async () => ({ ok: true })),
    uninstallApp: vi.fn(),
    launchApp: vi.fn(),
    onInstallProgress: (_cb: any) => () => {},
  });

  it('offers Install for a win32+winget tile on Windows, and names the runner honestly', async () => {
    (window as any).loadkit = installerApi();
    render(<Detail entry={wingetEntry as any} platform="win32" onBack={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add to Steam' })).toBeNull();
    expect(screen.getByTestId('detail-subtitle').textContent)
      .toBe('Windows Package Manager · Publisher.Package');
  });

  it('offers Install for a darwin+brew tile on macOS', async () => {
    (window as any).loadkit = installerApi();
    render(<Detail entry={brewEntry as any} platform="darwin" onBack={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
    expect(screen.getByTestId('detail-subtitle').textContent).toBe('Homebrew cask · prismlauncher');
  });

  it('says "not available on macOS yet" for a Windows-only tile viewed on a Mac — never "streaming shortcut"', async () => {
    (window as any).loadkit = installerApi();
    render(<Detail entry={wingetEntry as any} platform="darwin" onBack={() => {}} />);
    expect(screen.getByTestId('detail-subtitle').textContent).toBe('Not available on macOS yet.');
    // No dead buttons: nothing can install it here and there is no url to open.
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to Steam' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
  });

  it('does not describe a Linux tile as a Flatpak when viewed on a Mac', async () => {
    // The partial-luck case: a tile with linux AND darwin sources works by accident on macOS,
    // but the subtitle must describe the source that will actually run, not the first one.
    const dual = {
      id: 'prism', name: 'Prism Launcher', url: '', art: {}, category: 'Games',
      sources: [
        { platform: 'linux', runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' },
        { platform: 'darwin', runnerType: 'brew', installSource: 'prismlauncher', launchTarget: 'Prism Launcher' },
      ],
    };
    (window as any).loadkit = installerApi();
    render(<Detail entry={dual as any} platform="darwin" onBack={() => {}} />);
    expect(screen.getByTestId('detail-subtitle').textContent).toBe('Homebrew cask · prismlauncher');
  });

  it('still renders a web tile as a web tile on any platform', async () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'n/a' }),
      isAddedToSteam: async () => false, addToSteam: vi.fn(), removeFromSteam: vi.fn(),
      launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="darwin" onBack={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Add to Steam' })).toBeTruthy();
    expect(screen.getByTestId('detail-subtitle').textContent).toMatch(/streaming shortcut/i);
  });

  it('shows a friendly error note when launchApp rejects, without crashing', async () => {
    const entry = { id: 'discord', name: 'Discord', url: '', art: { 'cover-2:3': { url: 'c' } }, category: 'Apps',
      sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }] };
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: false, userCount: 0, chrome: 'n/a' }),
      isAddedToSteam: async () => false,
      isInstalled: vi.fn().mockResolvedValue(true),
      installApp: vi.fn(),
      uninstallApp: vi.fn(),
      launchApp: vi.fn(async () => { throw new Error('NotImplementedError: Launch not implemented for platform: darwin (Linux only this slice)'); }),
      onInstallProgress: (_cb: any) => () => {},
    };
    render(<Detail entry={entry as any} platform="linux" onBack={() => {}} />);
    const launch = await screen.findByRole('button', { name: 'Launch' });
    launch.click();
    // NOT "Linux/Steam Deck only": a NotImplementedError from app dispatch means the registry
    // doesn't know this runnerType, which is a client-too-old state on ANY platform.
    await screen.findByText(/newer version of loadkit|went wrong/i);
    expect(screen.getByText('Discord')).toBeTruthy();
  });

  it('records a launch and toggles favorite via window.loadkit', async () => {
    const recordLaunch = vi.fn().mockResolvedValue(undefined);
    const onToggleFavorite = vi.fn();
    (window as any).loadkit = {
      getSteamStatus: vi.fn().mockResolvedValue({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: vi.fn().mockResolvedValue(true),
      isInstalled: vi.fn().mockResolvedValue(false),
      addToSteam: vi.fn(),
      removeFromSteam: vi.fn(),
      launchExternal: vi.fn().mockResolvedValue(undefined),
      installChrome: vi.fn(),
      recordLaunch,
    };
    const localEntry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: {}, category: 'Entertainment' };
    render(<Detail entry={localEntry} platform="linux" onBack={() => {}} favorited={false} onToggleFavorite={onToggleFavorite} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Launch' }));
    await waitFor(() => expect(recordLaunch).toHaveBeenCalledWith('netflix'));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
    expect(onToggleFavorite).toHaveBeenCalledWith(true);
  });

  // Hero degradation: a game with no hero-wide asset must not render an empty banner — the
  // screen should look exactly like it did before this task (no hero region at all).
  it('renders no hero banner when the entry has no hero-wide asset', () => {
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(), removeFromSteam: vi.fn(), launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={entry} platform="linux" onBack={() => {}} />);
    expect(screen.queryByTestId('detail-hero')).toBeNull();
    expect(screen.queryByTestId('detail-hero-logo')).toBeNull();
  });

  it('renders the hero banner with the logo image wired up', () => {
    const heroEntry = {
      id: 'doom', name: 'Doom', url: 'x', category: 'Games',
      art: {
        'cover-2:3': { url: 'c' },
        'hero-wide': { url: 'https://cdn/h.jpg' },
        'logo-transparent': { url: 'https://cdn/logo.png', anchor: 'UpperLeft' },
      },
    };
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(), removeFromSteam: vi.fn(), launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={heroEntry as any} platform="linux" onBack={() => {}} />);
    expect(screen.getByTestId('detail-hero')).toBeInTheDocument();
    expect(screen.getByTestId('detail-hero-logo')).toHaveAttribute('src', 'https://cdn/logo.png');
  });

  // The anchor is load-bearing by design: Steam caches a *trimmed* logo whose height varies per
  // title (measured 640×360, 640×191, 640×74 for different games — not a fixed canvas), so a
  // silently wrong mapping here would misplace logos with nothing to catch it. Covers all 5 real
  // Payload enum values (apps/loadkit-catalog's enum_assets_anchor) plus the absent-anchor default.
  it.each([
    ['UpperLeft', 'items-start', 'justify-start'],
    ['CenterCenter', 'items-center', 'justify-center'],
    ['UpperCenter', 'items-start', 'justify-center'],
    ['BottomCenter', 'items-end', 'justify-center'],
    ['BottomLeft', 'items-end', 'justify-start'],
    [undefined, 'items-end', 'justify-start'], // absent anchor defaults to BottomLeft
  ])('positions the logo for anchor=%s', (anchor, expectedVertical, expectedHorizontal) => {
    const heroEntry = {
      id: 'doom', name: 'Doom', url: 'x', category: 'Games',
      art: {
        'cover-2:3': { url: 'c' },
        'hero-wide': { url: 'https://cdn/h.jpg' },
        'logo-transparent': { url: 'https://cdn/logo.png', ...(anchor ? { anchor } : {}) },
      },
    };
    (window as any).loadkit = {
      getSteamStatus: async () => ({ steamInstalled: true, userCount: 1, chrome: 'present' }),
      isAddedToSteam: async () => false,
      addToSteam: vi.fn(), removeFromSteam: vi.fn(), launchExternal: vi.fn(), installChrome: vi.fn(),
    };
    render(<Detail entry={heroEntry as any} platform="linux" onBack={() => {}} />);
    const logo = screen.getByTestId('detail-hero-logo');
    expect(logo.parentElement?.className).toContain(expectedVertical);
    expect(logo.parentElement?.className).toContain(expectedHorizontal);
  });
});
