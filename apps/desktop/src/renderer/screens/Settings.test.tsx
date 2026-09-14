import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppInfo } from '@shared/types';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Settings } from './Settings';
import { manualModeAtom, displayModeAtom, platformAtom } from '../input/inputMode';
import { betaOptInAtom } from '../lib/flags';
import { telemetryAtom } from '../lib/telemetry';
import { presentationAtom } from '../lib/presentation';
import type { LoadkitApi, PlatformInfo } from '@shared/types';

init({ debug: false });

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
    expect(screen.getByText(/nothing is in beta/i)).toBeTruthy();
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
    const section = screen.getByText('Presentation').closest('section');
    if (!section) throw new Error('Presentation section not found');
    return { setPresentation, store, section: within(section) };
  }

  it('is a distinct section from Display mode', () => {
    const { section } = setup();
    expect(section.getByText(/Big Picture forces full-screen/i)).toBeTruthy();
    // "Display mode" density copy must not have bled into this section.
    expect(section.queryByText(/density preset/i)).toBeNull();
  });

  it('calls setPresentation with "auto" from the Auto button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Auto' }));
    expect(setPresentation).toHaveBeenCalledWith('auto');
    expect(store.get(presentationAtom)).toBe('auto');
  });

  it('calls setPresentation with "desktop" from the Desktop window button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Desktop window' }));
    expect(setPresentation).toHaveBeenCalledWith('desktop');
    expect(store.get(presentationAtom)).toBe('desktop');
  });

  it('calls setPresentation with "big-picture" from the Big Picture button', () => {
    const { setPresentation, store, section } = setup();
    fireEvent.click(section.getByRole('button', { name: 'Big Picture' }));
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
    expect(await screen.findByText('0.1.8')).toBeTruthy();
  });

  it('says up to date when the check succeeded and nothing is pending', async () => {
    withInfo(info());
    render(<Settings />);
    expect(await screen.findByText('Up to date')).toBeTruthy();
  });

  // THE case this section exists for: a failed check used to be invisible everywhere.
  it('surfaces a FAILED check, with the reason', async () => {
    withInfo(info({ lastCheck: { state: 'failed', detail: 'ENOTFOUND dl.getloadkit.com' } }));
    render(<Settings />);
    expect(await screen.findByText(/Check failed — ENOTFOUND dl\.getloadkit\.com/)).toBeTruthy();
  });

  it('reassures that a failed check does not affect games or fixes', async () => {
    withInfo(info({ lastCheck: { state: 'failed' } }));
    render(<Settings />);
    expect(await screen.findByText(/games and fixes are unaffected/)).toBeTruthy();
  });

  it('distinguishes never-checked from checked-and-fine', async () => {
    withInfo(info({ lastCheck: { state: 'never' } }));
    render(<Settings />);
    expect(await screen.findByText('Not checked yet')).toBeTruthy();
  });

  it('reports a downloaded update as ready to apply', async () => {
    withInfo(info({ updateStatus: { kind: 'ready', version: '0.1.9' } }));
    render(<Settings />);
    expect(await screen.findByText(/0\.1\.9 ready — restart to apply/)).toBeTruthy();
  });

  it('offers Restart to update only when an update is ready, and presses through to main', async () => {
    const installUpdateNow = vi.fn(async () => ({ kind: 'installing', via: 'self' }));
    withInfo(info({ updateStatus: { kind: 'ready', version: '0.1.9' } }));
    (window as any).loadkit.installUpdateNow = installUpdateNow;
    render(<Settings />);
    const btn = await screen.findByText('Restart to update');
    fireEvent.click(btn);
    expect(installUpdateNow).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Restarting to update to 0\.1\.9/)).toBeTruthy();
  });

  it('has no Restart to update row when nothing is ready', async () => {
    withInfo(info());
    render(<Settings />);
    expect(await screen.findByText('Up to date')).toBeTruthy();
    expect(screen.queryByText('Restart to update')).toBeNull();
  });

  it('prefers a pending update over the check result', async () => {
    withInfo(info({ updateStatus: { kind: 'downloading', version: '0.1.9' }, lastCheck: { state: 'ok' } }));
    render(<Settings />);
    expect(await screen.findByText(/Downloading 0\.1\.9/)).toBeTruthy();
  });

  // An older main process has no such IPC. Say so rather than spinning forever.
  it('says unavailable when the IPC is missing entirely', async () => {
    withInfo(null);
    render(<Settings />);
    expect(await screen.findAllByText('unavailable')).toHaveLength(2);
  });
});
