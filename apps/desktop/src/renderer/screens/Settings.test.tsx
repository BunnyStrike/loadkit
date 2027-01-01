import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppInfo } from '@shared/types';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { Settings } from './Settings';
import { manualModeAtom, displayModeAtom, platformAtom } from '../input/inputMode';
import { betaOptInAtom } from '../lib/flags';
import { telemetryAtom } from '../lib/telemetry';
import { presentationAtom } from '../lib/presentation';
import type { LoadkitApi, PlatformInfo } from '@shared/types';

init({ debug: false });

const openSection = (id: string) => fireEvent.click(screen.getByTestId(`settings-nav-${id}`));

describe('Settings', () => {
  it('reflects the resolved display mode and updates the manual override', () => {
    const store = createStore();
    store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1440, height: 900 } });
    render(<Provider store={store}><Settings /></Provider>);
    expect(screen.getByTestId('detected-mode').textContent).toBe('desktop');
    fireEvent.click(screen.getByRole('button', { name: 'TV' }));
    expect(store.get(manualModeAtom)).toBe('tv');
    expect(store.get(displayModeAtom)).toBe('tv');
  });
});

describe('Settings — controller scroll', () => {
  // Every focusable Settings control must wire useFocusScroll, or D-pad focus moves onto rows
  // below the fold while the viewport stays put — the selector vanishes and reads as "the D-pad
  // stopped scrolling" (reported on hardware, 0.1.34, 2026-09-08). The Settings root auto-focuses
  // a child on mount, so a focused control must scroll its [data-scroll-viewport] ancestor.
  const originalScrollTo = (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 0));
    (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo = originalScrollTo;
    vi.restoreAllMocks();
  });

  it('scrolls the focused control into its viewport (so the D-pad selector follows below the fold)', async () => {
    const scrollTo = vi.fn();
    // jsdom elements have no scrollTo; provide one so useFocusScroll's guard passes and we can
    // observe the call. The value is unimportant under jsdom (no layout) — that it is called on
    // focus is the whole point.
    (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo = scrollTo;
    const store = createStore();
    store.set(platformAtom, { os: 'linux', nodePlatform: 'linux', isSteamDeck: true, isGameMode: true, deviceClass: 'steam-machine', screen: { width: 3840, height: 2160 } });
    render(
      <Provider store={store}>
        <div data-scroll-viewport style={{ overflow: 'auto' }}><Settings /></div>
      </Provider>,
    );
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
  });
});

describe('Settings beta section', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  };

  // window.loadkit is global: leaving a stub behind leaks into every later suite in this file
  // and any that shares the environment. Restore in afterEach, same pattern used anywhere else
  // in this codebase that stubs window.loadkit for a test.
  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  afterEach(async () => {
    // Drain the queue BEFORE Testing Library unmounts. Norigin answers each focus notification
    // through an async layout lookup that chains into the next node, and adding any hook here
    // shifts the unmount into the middle of that chain - the leftover promise then resolves
    // against a component that has been unregistered and throws `undefined.onFocus`, which
    // vitest reports as an unhandled rejection and fails the run. Letting the chain finish
    // while the tree is still mounted is what keeps this suite quiet.
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    vi.restoreAllMocks();
  });

  function setup(setBeta = vi.fn().mockResolvedValue({ ok: true }), betaOptIn = false) {
    const store = createStore();
    store.set(platformAtom, platform);
    // The opt-in as loadFlagsInto would have seeded it at boot.
    store.set(betaOptInAtom, betaOptIn);
    (window as unknown as { loadkit: unknown }).loadkit = {
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn }), setBeta },
    };
    render(<Provider store={store}><Settings /></Provider>);
    openSection('beta');
    return { setBeta, store };
  }

  const betaSwitch = () => screen.getByRole('switch', { name: /beta features/i });

  it('shows the beta toggle off by default', () => {
    setup();
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  // THE regression this section exists for. Opting in requires a restart, so the very next
  // render of this screen is a fresh process: if the switch does not read the persisted opt-in
  // it draws "off" for a user who is opted in, and switching beta back off - the only escape
  // hatch when a beta feature misbehaves - takes two clicks, the first silently re-saving true.
  it('shows the beta toggle ON when the stored opt-in is true', () => {
    setup(vi.fn().mockResolvedValue({ ok: true }), true);
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'true');
  });

  it('turns a stored opt-in back off in ONE click', async () => {
    const { setBeta } = setup(vi.fn().mockResolvedValue({ ok: true }), true);
    fireEvent.click(betaSwitch());
    await screen.findByText(/restart loadkit/i);
    expect(setBeta).toHaveBeenCalledWith(false);
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('persists the opt-in and asks for a restart', async () => {
    const { setBeta } = setup();
    fireEvent.click(betaSwitch());
    await screen.findByText(/restart loadkit/i);
    expect(setBeta).toHaveBeenCalledWith(true);
  });

  // Flags resolve once at startup, so a restart is needed only while the saved value differs
  // from the one this session booted with. Toggling back asks the user to restart for nothing.
  it('drops the restart notice when the opt-in returns to where it started', async () => {
    setup();
    fireEvent.click(betaSwitch());
    await screen.findByText(/restart loadkit/i);
    fireEvent.click(betaSwitch());
    await vi.waitFor(() => {
      expect(screen.queryByText(/restart loadkit/i)).toBeNull();
    });
  });

  // A failed write must be visible. Silently showing the switch as ON when nothing was saved
  // produces bug reports about a state the user was never in.
  it('surfaces a write failure and leaves the switch off', async () => {
    setup(vi.fn().mockResolvedValue({ ok: false, error: 'EROFS' }));
    fireEvent.click(betaSwitch());
    await screen.findByText(/EROFS/);
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  // Internal flags must never be listed, or the stage stops meaning anything. Today the only
  // declared flag is internal, so the section should show its empty state.
  it('does not list internal-stage features', () => {
    setup();
    expect(screen.queryByText(/Prism instance or world/i)).toBeNull();
    expect(screen.getByText(/no unfinished features/i)).toBeTruthy();
  });
});

describe('Settings usage report section', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  };

  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  afterEach(async () => {
    // See the beta-section afterEach above for why the queue must drain before unmount.
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    vi.restoreAllMocks();
  });

  function setup({
    setEnabled = vi.fn().mockResolvedValue({ ok: true }),
    resetInstallId = vi.fn().mockResolvedValue({ ok: true }),
    get = vi.fn().mockResolvedValue({ decided: true, enabled: true, installId: 'id' }),
    enabled = true,
  }: {
    setEnabled?: ReturnType<typeof vi.fn>;
    resetInstallId?: ReturnType<typeof vi.fn>;
    get?: ReturnType<typeof vi.fn>;
    enabled?: boolean;
  } = {}) {
    const store = createStore();
    store.set(platformAtom, platform);
    // The state as loadTelemetryInto would have seeded it at boot.
    store.set(telemetryAtom, { decided: true, enabled, installId: 'id' });
    (window as unknown as { loadkit: unknown }).loadkit = {
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn: false }), setBeta: vi.fn() },
      telemetry: { get, setEnabled, resetInstallId },
    };
    render(<Provider store={store}><Settings /></Provider>);
    openSection('privacy');
    return { setEnabled, resetInstallId, get, store };
  }

  const usageSwitch = () => screen.getByRole('switch', { name: /usage report/i });

  it('renders the Usage report switch from the atom and only flips after main confirms', async () => {
    const { setEnabled, store } = setup({ enabled: true });
    expect(usageSwitch()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(usageSwitch());
    expect(setEnabled).toHaveBeenCalledWith(false);
    // Optimism would be wrong here: the switch must not flip before main confirms.
    await waitFor(() => expect(usageSwitch()).toHaveAttribute('aria-checked', 'false'));
    expect(store.get(telemetryAtom).enabled).toBe(false);
  });

  // The defect: `max-w-3xl px-shell pt-7` with no mx-auto, so Settings rendered as a ~530px
  // column glued to the left edge of a 3840px window with ~85% of it empty. Four screens had
  // this shape; <Screen> is what stops a fifth acquiring it.
  it('centres its column rather than pinning it to the left edge', () => {
    const { container } = render(<Settings />);
    const root = container.querySelector('.app-shell')!;
    expect(root.className).toContain('max-w-[90em]');
    expect(root.className).toContain('mx-auto');
  });

  it('Quit Loadkit asks main to quit — the only in-app exit in Game Mode', () => {
    const quit = vi.fn(async () => true);
    (window as any).loadkit = { ...(window as any).loadkit, quit };
    render(<Settings />);
    fireEvent.click(screen.getByText('Quit Loadkit'));
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('Reset install id calls main and shows the confirmation line', async () => {
    const { resetInstallId } = setup();
    fireEvent.click(screen.getByText(/reset install id/i));
    await waitFor(() => expect(resetInstallId).toHaveBeenCalled());
    expect(await screen.findByText(/new id/i)).toBeInTheDocument();
  });
});

// A SEPARATE axis from the "Display mode" density section above (manualModeAtom /
// displayModeAtom) — this section drives window fullscreen state, not UI density, so it gets
// its own describe block and its buttons are queried scoped to its <section> (both sections
// have an "Auto" option, so an unscoped getByRole('button', { name: 'Auto' }) would be
// ambiguous).
describe('Settings presentation section', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  };

  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  afterEach(async () => {
    // See the beta-section afterEach above for why the queue must drain before unmount.
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    vi.restoreAllMocks();
  });

  function setup(setPresentation = vi.fn().mockResolvedValue(undefined)) {
    const store = createStore();
    store.set(platformAtom, platform);
    (window as unknown as { loadkit: unknown }).loadkit = {
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn: false }), setBeta: vi.fn() },
      setPresentation,
    };
    render(<Provider store={store}><Settings /></Provider>);
    return { setPresentation, store, section: within(screen.getByRole('group', { name: 'Open as' })) };
  }

  it('is a distinct section from Display mode', () => {
    const { section } = setup();
    expect(section.getByText('Open as')).toBeTruthy();
    expect(section.getByText(/Auto goes full screen in Game Mode/i)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Layout' })).toBeTruthy();
  });

  it('calls setPresentation with "auto" from the Auto button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Auto' }));
    expect(setPresentation).toHaveBeenCalledWith('auto');
    expect(store.get(presentationAtom)).toBe('auto');
  });

  it('calls setPresentation with "desktop" from the Window button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Window' }));
    expect(setPresentation).toHaveBeenCalledWith('desktop');
    expect(store.get(presentationAtom)).toBe('desktop');
  });

  it('calls setPresentation with "big-picture" from the Full screen button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Full screen' }));
    expect(setPresentation).toHaveBeenCalledWith('big-picture');
    expect(store.get(presentationAtom)).toBe('big-picture');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// About. Until 2026-08-28 there was no way to see which build you were running, and a failed
// update check was invisible everywhere in the product.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('Settings — About', () => {
  const info = (over: Partial<AppInfo> = {}): AppInfo => ({
    version: '0.1.8',
    updateStatus: { kind: 'idle' },
    lastCheck: { state: 'ok', at: '2026-08-28T00:00:00.000Z' },
    ...over,
  });
  const withInfo = (v: AppInfo | null) => {
    (window as any).loadkit = v
      ? { ...(window as any).loadkit, getAppInfo: vi.fn(async () => v) }
      : { ...(window as any).loadkit, getAppInfo: undefined };
  };

  it('shows the running version', async () => {
    withInfo(info());
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText('0.1.8')).toBeTruthy();
  });

  it('says up to date when the check succeeded and nothing is pending', async () => {
    withInfo(info());
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText('Up to date')).toBeTruthy();
  });

  // THE case this section exists for: a failed check used to be invisible everywhere.
  it('surfaces a FAILED check, with the reason', async () => {
    withInfo(info({ lastCheck: { state: 'failed', detail: 'ENOTFOUND dl.getloadkit.com' } }));
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText(/Check failed — ENOTFOUND dl\.getloadkit\.com/)).toBeTruthy();
  });

  it('reassures that a failed check does not affect games or fixes', async () => {
    withInfo(info({ lastCheck: { state: 'failed' } }));
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText(/games and fixes are unaffected/)).toBeTruthy();
  });

  it('distinguishes never-checked from checked-and-fine', async () => {
    withInfo(info({ lastCheck: { state: 'never' } }));
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText('Not checked yet')).toBeTruthy();
  });

  it('reports a downloaded update as ready to apply', async () => {
    withInfo(info({ updateStatus: { kind: 'ready', version: '0.1.9' } }));
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText(/0\.1\.9 ready — restart to apply/)).toBeTruthy();
  });

  it('offers Restart to update only when an update is ready, and presses through to main', async () => {
    const installUpdateNow = vi.fn(async () => ({ kind: 'installing', via: 'self' }));
    withInfo(info({ updateStatus: { kind: 'ready', version: '0.1.9' } }));
    (window as any).loadkit.installUpdateNow = installUpdateNow;
    render(<Settings />);
    openSection('updates');
    const btn = await screen.findByText('Restart to update');
    fireEvent.click(btn);
    expect(installUpdateNow).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Restarting to update to 0\.1\.9/)).toBeTruthy();
  });

  it('has no Restart to update row when nothing is ready', async () => {
    withInfo(info());
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText('Up to date')).toBeTruthy();
    expect(screen.queryByText('Restart to update')).toBeNull();
  });

  it('prefers a pending update over the check result', async () => {
    withInfo(info({ updateStatus: { kind: 'downloading', version: '0.1.9' }, lastCheck: { state: 'ok' } }));
    render(<Settings />);
    openSection('updates');
    expect(await screen.findByText(/Downloading 0\.1\.9/)).toBeTruthy();
  });

  // An older main process has no such IPC. Say so rather than spinning forever.
  it('says unavailable when the IPC is missing entirely', async () => {
    withInfo(null);
    render(<Settings />);
    openSection('updates');
    expect(await screen.findAllByText('unavailable')).toHaveLength(2);
  });
});

describe('Settings — sections, This device, Copy diagnostics', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: true,
    deviceClass: 'steam-machine', screen: { width: 3840, height: 2160 },
  };
  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
    vi.restoreAllMocks();
  });

  function setup(readDiagnostics = vi.fn().mockResolvedValue('{\n  "app": 1\n}')) {
    const store = createStore();
    store.set(platformAtom, platform);
    (window as unknown as { loadkit: unknown }).loadkit = {
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn: false }), setBeta: vi.fn() },
      getAppInfo: vi.fn(async () => ({ version: '0.1.54', updateStatus: { kind: 'idle' }, lastCheck: { state: 'ok' } })),
      readDiagnostics,
    };
    render(<Provider store={store}><Settings /></Provider>);
    return { readDiagnostics };
  }
  const setClipboard = (writeText: unknown) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  it('lists all six sections and Quit in the nav', () => {
    setup();
    const nav = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    for (const n of ['Display & controls', 'Storage', 'Updates', 'Privacy', 'Beta features', 'This device', 'Quit Loadkit']) {
      expect(nav.getByRole('button', { name: n })).toBeTruthy();
    }
  });

  it('starts with focus on a real nav control, and D-pad Right moves into the pane', async () => {
    setup();
    await waitFor(() => expect(document.querySelector('.is-focused[data-focusable="true"]')).toBeTruthy());
    const focused = () => document.querySelector('.is-focused[data-focusable="true"]') as HTMLElement;
    expect(focused().closest('nav')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(focused().closest('main')).toBeTruthy());
  });

  it('D-pad Right does not leave the nav when the pane has nothing focusable', async () => {
    setup();
    await waitFor(() => expect(document.querySelector('.is-focused[data-focusable="true"]')).toBeTruthy());
    openSection('updates');
    await act(async () => { setFocus('settings-nav-updates'); });
    expect(document.querySelector('main [data-focusable="true"]')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await act(async () => {});
    expect((document.querySelector('.is-focused[data-focusable="true"]') as HTMLElement).closest('nav')).toBeTruthy();
  });

  it('shows plain-language device lines with no raw true/false', () => {
    setup();
    openSection('device');
    const pane = screen.getByRole('main');
    expect(pane.textContent).toContain('Steam Machine');
    expect(pane.textContent).toContain('In Game Mode');
    expect(pane.textContent).not.toMatch(/\b(true|false)\b/i);
  });

  it('Copy diagnostics reads the report, writes it to the clipboard and says Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard(writeText);
    const { readDiagnostics } = setup();
    openSection('device');
    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    expect(await screen.findByText('Copied')).toBeTruthy();
    expect(readDiagnostics).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('{\n  "app": 1\n}');
  });

  it('shows the report in a sheet when the clipboard rejects, and Back closes it', async () => {
    setClipboard(vi.fn().mockRejectedValue(new Error('denied')));
    setup();
    openSection('device');
    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    const text = await screen.findByTestId('diagnostics-text');
    expect(text.textContent).toContain('"app": 1');
    expect(screen.queryByText('Copied')).toBeNull();
    await act(async () => {}); // let the sheet start listening for Back
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('diagnostics-text')).toBeNull());
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toBe('Copy diagnostics'));
  });

  it('shows the sheet when there is no clipboard API at all', async () => {
    delete (navigator as { clipboard?: unknown }).clipboard;
    setup();
    openSection('device');
    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    expect(await screen.findByTestId('diagnostics-text')).toBeTruthy();
  });

  it('says so when the report cannot be read', async () => {
    setup(vi.fn().mockRejectedValue(new Error('boom')));
    openSection('device');
    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    expect(await screen.findByText('Could not read the report')).toBeTruthy();
  });
});

describe('Settings developer mode', () => {
  const mkPlatform = (os: 'linux' | 'macos'): PlatformInfo => ({
    os, nodePlatform: os === 'linux' ? 'linux' : 'darwin', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  });
  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    vi.restoreAllMocks();
  });

  function setup(os: 'linux' | 'macos') {
    let unlocked = false;
    const listeners = new Set<(s: unknown) => void>();
    const status = () => ({
      available: os === 'linux', unlocked, access: { on: false, user: 'deck', port: 2222 },
      keys: [], devtools: { enabled: false, live: false }, history: [],
    });
    const push = () => listeners.forEach((l) => l(status()));
    const developer = {
      getStatus: vi.fn(() => Promise.resolve(status())),
      unlock: vi.fn(() => { if (os === 'linux') unlocked = true; push(); return Promise.resolve(); }),
      hide: vi.fn(() => { unlocked = false; push(); return Promise.resolve(); }),
      onChanged: vi.fn((cb: (s: unknown) => void) => { listeners.add(cb); cb(status()); return () => listeners.delete(cb); }),
    };
    const info: AppInfo = { version: '0.1.56', updateStatus: { kind: 'idle' }, lastCheck: { state: 'ok' } };
    (window as unknown as { loadkit: unknown }).loadkit = {
      developer, getAppInfo: () => Promise.resolve(info),
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn: false }), setBeta: vi.fn() },
    };
    const store = createStore();
    store.set(platformAtom, mkPlatform(os));
    render(<Provider store={store}><Settings /></Provider>);
    return { developer };
  }

  const toggle = () => screen.findByTestId('developer-mode-toggle');

  it('the toggle asks first; Turn on unlocks, toasts and opens the Developer section', async () => {
    const { developer } = setup('linux');
    openSection('device');
    expect(screen.queryByTestId('settings-nav-developer')).toBeNull();
    fireEvent.click(await toggle());
    expect(developer.unlock).not.toHaveBeenCalled();
    const dialog = await screen.findByTestId('developer-mode-confirm');
    expect(dialog.textContent).toContain('Each tool has its own switch, and every switch starts off.');
    fireEvent.click(screen.getByTestId('developer-mode-confirm-on'));
    expect(developer.unlock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Developer mode on')).toBeTruthy();
    expect(await screen.findByTestId('settings-nav-developer')).toBeTruthy();
    expect(await screen.findByText('Developer access is off. Nothing is listening.')).toBeTruthy();
  });

  it('Cancel closes the confirm without turning anything on', async () => {
    const { developer } = setup('linux');
    openSection('device');
    fireEvent.click(await toggle());
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('developer-mode-confirm')).toBeNull());
    expect(developer.unlock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('settings-nav-developer')).toBeNull();
  });

  it('is not offered on macOS', async () => {
    const { developer } = setup('macos');
    openSection('device');
    await screen.findByTestId('copy-diagnostics');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('developer-mode-toggle')).toBeNull();
    expect(developer.unlock).not.toHaveBeenCalled();
  });

  it('pressing the toggle while on turns developer mode off in one press', async () => {
    const { developer } = setup('linux');
    openSection('device');
    fireEvent.click(await toggle());
    fireEvent.click(await screen.findByTestId('developer-mode-confirm-on'));
    await screen.findByTestId('settings-nav-developer');
    openSection('device');
    fireEvent.click(await toggle());
    expect(developer.hide).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('settings-nav-developer')).toBeNull());
    expect(screen.queryByTestId('developer-mode-confirm')).toBeNull();
  });

  it('Turn off developer mode in the Developer section removes the entry, focusing a real control', async () => {
    setup('linux');
    openSection('device');
    fireEvent.click(await toggle());
    fireEvent.click(await screen.findByTestId('developer-mode-confirm-on'));
    const off = await screen.findByRole('button', { name: 'Turn off developer mode' });
    await act(async () => {}); // let the section join controller navigation first
    fireEvent.click(off);
    await waitFor(() => expect(screen.queryByTestId('settings-nav-developer')).toBeNull());
    await waitFor(() => {
      expect(document.querySelector('.is-focused')).toBe(screen.getByTestId('settings-nav-display'));
    });
  });

  it('falls back to Display when status flips to locked while Developer is open', async () => {
    const { developer } = setup('linux');
    openSection('device');
    fireEvent.click(await toggle());
    fireEvent.click(await screen.findByTestId('developer-mode-confirm-on'));
    expect(await screen.findByRole('button', { name: 'Turn off developer mode' })).toBeTruthy();
    await act(async () => {}); // let Settings record that Developer is the open section
    act(() => { developer.hide(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Turn off developer mode' })).toBeNull());
    expect(await screen.findByTestId('detected-mode')).toBeTruthy();
  });

  it('hidden but access stuck on: Developer opens with the error and a working Turn off', async () => {
    const stuck = {
      available: true, unlocked: false, keys: [], devtools: { enabled: false, live: false }, history: [],
      access: { on: true, user: 'deck', port: 2222, endsAt: 1, error: "Couldn't stop a leftover SSH server. Retrying" },
    };
    const setAccess = vi.fn(() => Promise.resolve({ ok: true as const }));
    const info: AppInfo = { version: '0.1.56', updateStatus: { kind: 'idle' }, lastCheck: { state: 'ok' } };
    (window as unknown as { loadkit: unknown }).loadkit = {
      developer: { getStatus: vi.fn(() => Promise.resolve(stuck)), onChanged: vi.fn((cb: (s: unknown) => void) => { cb(stuck); return () => {}; }), setAccess },
      getAppInfo: () => Promise.resolve(info),
      flags: { get: () => Promise.resolve({ flags: {}, betaOptIn: false }), setBeta: vi.fn() },
    };
    const store = createStore();
    store.set(platformAtom, mkPlatform('linux'));
    render(<Provider store={store}><Settings initialSection="developer" /></Provider>);
    expect((await screen.findByTestId('developer-error')).textContent).toBe("Couldn't stop a leftover SSH server. Retrying");
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(setAccess).toHaveBeenCalledWith(false);
  });
});

describe('Settings — Mods catalog', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  };
  const REASON = "Loadkit can't read the saved mods catalog data on this device, so it shows no mods from the catalog.";
  const originalLoadkit = (window as { loadkit?: LoadkitApi }).loadkit;
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 0));
    (window as { loadkit?: LoadkitApi }).loadkit = originalLoadkit;
    vi.restoreAllMocks();
  });
  function setup(statuses: Array<{ failing: boolean; reason?: string; resettable?: boolean }>) {
    const catalogStatus = vi.fn();
    for (const status of statuses) catalogStatus.mockResolvedValueOnce(status);
    catalogStatus.mockResolvedValue(statuses[statuses.length - 1]);
    const resetCatalog = vi.fn().mockResolvedValue(undefined);
    const store = createStore();
    store.set(platformAtom, platform);
    (window as unknown as { loadkit: unknown }).loadkit = { mods: { catalogStatus, resetCatalog } };
    render(<Provider store={store}><Settings /></Provider>);
    openSection('updates');
    return { catalogStatus, resetCatalog };
  }
  const focusedText = () => document.querySelector('.is-focused[data-focusable="true"]')?.textContent;

  it('is not shown while the mods catalog is working', async () => {
    const { catalogStatus } = setup([{ failing: false }]);
    await waitFor(() => expect(catalogStatus).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Mods catalog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset mods catalog' })).toBeNull();
  });

  it('shows why, and resets only after a confirm that starts on Cancel', async () => {
    const { resetCatalog } = setup([{ failing: true, reason: REASON }, { failing: false }]);
    expect(await screen.findByText(REASON)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset mods catalog' }));
    await waitFor(() => expect(focusedText()).toBe('Cancel'));
    expect(resetCatalog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(focusedText()).toBe('Reset mods catalog'));
    expect(resetCatalog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reset mods catalog' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(resetCatalog).toHaveBeenCalledOnce());
    // Fixed: the row goes away and focus moves on to the section list instead of vanishing with the button.
    await waitFor(() => expect(screen.queryByText('Mods catalog')).toBeNull());
    await waitFor(() => expect(document.querySelector('.is-focused[data-focusable="true"]')?.closest('nav')).toBeTruthy());
  });

  it('shows why but offers no reset when a reset cannot fix it', async () => {
    const { catalogStatus } = setup([{ failing: true, reason: "Loadkit can't verify the mods catalog on this device.", resettable: false }]);
    expect(await screen.findByText(/can't verify the mods catalog/)).toBeTruthy();
    await waitFor(() => expect(catalogStatus).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Reset mods catalog' })).toBeNull();
  });

  it('keeps the reset available and says so when it did not take', async () => {
    const { resetCatalog } = setup([{ failing: true, reason: REASON }]);
    resetCatalog.mockRejectedValueOnce(new Error('EPERM'));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset mods catalog' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    expect(await screen.findByText(/could not be reset/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });
});
