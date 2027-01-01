import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { init, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import * as nav from '@noriginmedia/norigin-spatial-navigation';
import type { LaunchProfileView } from '@shared/launch-profile-api';
import { LaunchSettings, launchSettingsFirstFocusKey } from './LaunchSettings';

vi.mock('@noriginmedia/norigin-spatial-navigation', async (orig) => {
  const actual = await orig<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn(actual.setFocus) };
});

init({ debug: false, visualDebug: false });

const runners = (over: Partial<LaunchProfileView['runners'][number]>[] = []) => [
  { id: 'proton-10', label: 'Proton 10', capabilities: [], interim: false, current: true, downgrade: false, ...over[0] },
  { id: 'ge-10', label: 'GE-Proton 10', capabilities: ['fsr4-upgrade'], interim: true, current: false, downgrade: false, ...over[1] },
  { id: 'proton-9', label: 'Proton 9', capabilities: [], interim: false, current: false, downgrade: true, ...over[2] },
];
const view = (over: Partial<LaunchProfileView> = {}): LaunchProfileView => ({
  installationId: 'i1',
  effective: { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] },
  userLayer: null,
  runners: runners(),
  toggles: [
    { id: 'mangohud', label: 'MangoHud overlay', supported: true, on: false, source: 'Default' },
    { id: 'fsr4-upgrade', label: 'FSR 4 upgrade', supported: false, on: false, source: 'Default' },
    { id: 'dxvk-hud-fps', label: 'DXVK FPS counter', supported: true, on: false, source: 'Default' },
  ],
  editable: true,
  ...over,
});

let viewFn: ReturnType<typeof vi.fn>;
let setUser: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.mocked(nav.setFocus).mockClear();
  viewFn = vi.fn(async () => view());
  setUser = vi.fn(async () => ({ ok: true, view: view() }));
  (window as any).loadkit = { launchProfile: { view: viewFn, setUser } };
});
const mount = async (v: LaunchProfileView | null = view()) => {
  viewFn.mockResolvedValue(v);
  const r = render(<LaunchSettings store="gog" gameId="123" />);
  if (v) await screen.findByText('Launch settings');
  return r;
};

describe('LaunchSettings', () => {
  it('renders nothing when the game has no managed profile', async () => {
    const { container } = await mount(null);
    await waitFor(() => expect(viewFn).toHaveBeenCalledWith('gog', '123'));
    expect(container.textContent).toBe('');
  });

  it('shows heading, sub-text, runner badges and registers launch-settings focus keys', async () => {
    await mount();
    expect(screen.getByText('Applies the next time you play.')).toBeTruthy();
    expect(screen.getByText('· interim')).toBeTruthy();
    expect(screen.getAllByText('FSR 4 upgrade').length).toBeGreaterThan(0);
    await waitFor(() => expect(doesFocusableExist('launch-settings::runner::ge-10')).toBe(true));
    await waitFor(() => expect(doesFocusableExist('launch-settings::toggle::mangohud')).toBe(true));
    await waitFor(() => expect(doesFocusableExist('launch-settings::advanced')).toBe(true));
  });

  it('picking GE-Proton saves the runner; unsupported toggle says why', async () => {
    await mount();
    expect(screen.getByText('Not supported by Proton 10')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'FSR 4 upgrade' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'GE-Proton 10' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { runner: 'ge-10' }, undefined));
  });

  it('after the build changes, the FSR 4 toggle is enabled', async () => {
    const after = view({ runners: runners([{ current: false }, { current: true }]),
      toggles: view().toggles.map(t => t.id === 'fsr4-upgrade' ? { ...t, supported: true } : t) });
    setUser.mockResolvedValue({ ok: true, view: after });
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: 'GE-Proton 10' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'FSR 4 upgrade' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('after a pick the chosen build is highlighted and marked "Switches at next Play"; the installed one stays labelled Installed', async () => {
    const pending = view({ pendingRunner: 'ge-10', effective: { ...view().effective, runner: { value: 'ge-10', source: { kind: 'user' } } } });
    await mount(pending);
    expect(screen.getByRole('radio', { name: 'GE-Proton 10' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Proton 10' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Switches at next Play')).toBeTruthy();
    expect(screen.getByText('Installed')).toBeTruthy();
  });

  it('shows the installed build as chosen, with no pending label, when nothing is waiting', async () => {
    await mount();
    expect(screen.getByRole('radio', { name: 'Proton 10' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('Switches at next Play')).toBeNull();
  });

  it('picking the installed build while another is pending cancels the pending choice with no downgrade prompt', async () => {
    const pending = view({ pendingRunner: 'ge-10', runners: runners([{ downgrade: true }]) });
    await mount(pending);
    fireEvent.click(screen.getByRole('radio', { name: 'Proton 10' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { runner: 'proton-10' }, undefined));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not claim the game is running while a save is merely in flight', async () => {
    let finish: (v: unknown) => void = () => {};
    setUser.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
    await waitFor(() => expect(setUser).toHaveBeenCalled());
    expect((screen.getByRole('button', { name: 'MangoHud overlay' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/can't change while the game is running/)).toBeNull();
    finish({ ok: true, view: view() });
  });

  it('names the folder it shows so a game with two installations edits the right one', async () => {
    viewFn.mockResolvedValue(view());
    render(<LaunchSettings store="gog" gameId="123" installDir="/games/Two" />);
    await screen.findByText('Launch settings');
    expect(viewFn).toHaveBeenCalledWith('gog', '123', '/games/Two');
    fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { toggles: { mangohud: true } }, undefined, '/games/Two'));
  });

  it('toggling saves a toggles layer', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { toggles: { mangohud: true } }, undefined));
  });

  it('says when a community fix is in use and turns it off', async () => {
    const withFix = (on: boolean) => view({ communityFix: { hasFix: true }, toggles: [{ id: 'community-fixes', label: 'Community Proton fixes', supported: true, on, source: 'Default' }, ...view().toggles] });
    setUser.mockResolvedValue({ ok: true, view: withFix(false) });
    await mount(withFix(true));
    expect(screen.getByText(/community fix for this game/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Community Proton fixes' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { toggles: { 'community-fixes': false } }, undefined));
    expect(await screen.findByText(/Off for this game/)).toBeTruthy();
  });

  it('does not claim a fix it cannot know about', async () => {
    const toggles = [{ id: 'community-fixes', label: 'Community Proton fixes', supported: true, on: true, source: 'Default' }];
    const first = await mount(view({ communityFix: {}, toggles }));
    expect(screen.getByText(/If the new Proton build has a community fix/)).toBeTruthy();
    first.unmount();
    await mount(view({ communityFix: { hasFix: false }, toggles }));
    expect(screen.getByText(/has no community fix for it/)).toBeTruthy();
  });

  it('downgrade: confirm copy, Use it anyway re-calls with allowDowngrade, Cancel drops it', async () => {
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: 'Proton 9' }));
    expect(await screen.findByText('This game last ran with Proton 10. Older Proton may not start it; your saves stay in place.')).toBeTruthy();
    expect(setUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Older Proton may not start/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Proton 9' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use it anyway' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { runner: 'proton-9' }, { allowDowngrade: true }));
  });

  it('a downgrade error from setUser opens the same confirmation', async () => {
    setUser.mockResolvedValueOnce({ ok: false, code: 'downgrade', message: 'x', errors: [{ field: 'runner', message: 'downgrade' }] });
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: 'GE-Proton 10' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use it anyway' }));
    await waitFor(() => expect(setUser).toHaveBeenLastCalledWith('gog', '123', { runner: 'ge-10' }, { allowDowngrade: true }));
  });

  it('Reset all my changes calls setUser(null) and confirms a downgrade-back', async () => {
    setUser.mockResolvedValueOnce({ ok: false, code: 'downgrade', message: 'x' });
    await mount(view({ userLayer: { runner: 'ge-10', confirmedDowngrade: true }, runners: runners([{ current: false, downgrade: true }, { current: true, downgrade: false }]) }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset all my changes' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', null, undefined));
    expect(await screen.findByText('Resetting returns this game to the default Proton build, which is older than the current one. Your saves stay in place.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Use it anyway' }));
    await waitFor(() => expect(setUser).toHaveBeenLastCalledWith('gog', '123', null, { allowDowngrade: true }));
  });

  it('shows attribution and resets a single value', async () => {
    const v = view({
      userLayer: { toggles: { mangohud: true }, env: { DXVK_HUD: 'fps' } },
      effective: { runner: null, addArgs: [], removeArgs: [], ignored: [],
        env: { DXVK_HUD: { value: 'fps', source: { kind: 'recipe', recipeId: 'r', journalKey: 'k', title: 'Stutter fix' } } },
        toggles: { mangohud: { value: true, supported: true, source: { kind: 'user' } } } },
      toggles: view().toggles.map(t => t.id === 'mangohud' ? { ...t, on: true, source: 'You' } : t),
    });
    await mount(v);
    expect(screen.getByText('Your change')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
    expect(screen.getByText('From Stutter fix')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset MangoHud overlay' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { env: { DXVK_HUD: 'fps' } }, undefined));
  });

  it('validates environment variables inline with validateLayer messages and does not save', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
    fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'LD_PRELOAD' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This variable is managed by Loadkit and cannot be set.');
    expect(setUser).not.toHaveBeenCalled();
  });

  it('adds a valid env var and arguments', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
    fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'DXVK_ASYNC' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith('gog', '123', { env: { DXVK_ASYNC: '1' } }, undefined));
    fireEvent.change(screen.getByLabelText('Arguments to add'), { target: { value: '-windowed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add argument' }));
    await waitFor(() => expect(setUser).toHaveBeenLastCalledWith('gog', '123', { addArgs: ['-windowed'] }, undefined));
  });

  it('disables everything while not editable', async () => {
    await mount(view({ editable: false, userLayer: { toggles: { mangohud: true } } }));
    expect(screen.getByText("Settings can't change while the game is running or installing.")).toBeTruthy();
    expect((screen.getByRole('button', { name: 'MangoHud overlay' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Reset all my changes' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('radio', { name: 'GE-Proton 10' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('legacy install: runner picker disabled with the view reason', async () => {
    const reason = 'This installation predates runner choice; reinstall it to choose a Proton build.';
    await mount(view({ runners: runners(), runnerPickerDisabled: reason }));
    expect(screen.getByText(reason)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'GE-Proton 10' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['corrupt-reset', 'Your launch settings file was damaged and has been reset.'],
    ['runner-unavailable', "The chosen Proton build isn't available; using Proton 10."],
    ['runner-busy', "The Proton build can't change while the game is running."],
    ['runner-switch-cancelled', 'Switching Proton builds was cancelled.'],
    ['runner-downgrade-blocked', 'A recipe asked for an older Proton build, so the current one was kept.'],
    ['profile-unavailable', "Launch settings couldn't be applied last time."],
  ] as const)('notice %s', async (notice, text) => {
    await mount(view({ notice }));
    expect(screen.getByText(text)).toBeTruthy();
  });

  describe('fix round 1', () => {
    const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

    it('disables controls while a save is in flight and ignores a second change', async () => {
      const d = deferred<any>();
      setUser.mockReturnValueOnce(d.promise);
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
      await waitFor(() => expect((screen.getByRole('button', { name: 'DXVK FPS counter' }) as HTMLButtonElement).disabled).toBe(true));
      fireEvent.click(screen.getByRole('button', { name: 'DXVK FPS counter' }));
      expect(setUser).toHaveBeenCalledTimes(1);
      d.resolve({ ok: true, view: view({ userLayer: { toggles: { mangohud: true } } }) });
      await waitFor(() => expect((screen.getByRole('button', { name: 'DXVK FPS counter' }) as HTMLButtonElement).disabled).toBe(false));
    });

    it('keeps typed input and routes the server error to the field when setUser rejects', async () => {
      setUser.mockResolvedValueOnce({ ok: false, code: 'invalid', message: 'bad', errors: [{ field: 'env.DXVK_ASYNC', message: 'Server says no.' }] });
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
      fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'DXVK_ASYNC' } });
      fireEvent.change(screen.getByLabelText('Value'), { target: { value: '1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      expect((await screen.findByRole('alert')).textContent).toBe('Server says no.');
      expect((screen.getByLabelText('Variable name') as HTMLInputElement).value).toBe('DXVK_ASYNC');
      expect((screen.getByLabelText('Value') as HTMLInputElement).value).toBe('1');
      fireEvent.change(screen.getByLabelText('Value'), { target: { value: '2' } });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('clears inputs only after a successful save', async () => {
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
      fireEvent.change(screen.getByLabelText('Arguments to add'), { target: { value: '-windowed' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add argument' }));
      await waitFor(() => expect((screen.getByLabelText('Arguments to add') as HTMLInputElement).value).toBe(''));
    });

    it('re-fetches the view after a refused save', async () => {
      setUser.mockResolvedValueOnce({ ok: false, code: 'busy', message: 'busy' });
      await mount();
      viewFn.mockResolvedValue(view({ editable: false }));
      fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
      expect(await screen.findByText("Settings can't change while the game is running or installing.")).toBeTruthy();
      expect(viewFn).toHaveBeenCalledTimes(2);
    });

    it('re-fetches the view after a thrown save', async () => {
      setUser.mockRejectedValueOnce(new Error('ipc'));
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
      await waitFor(() => expect(viewFn).toHaveBeenCalledTimes(2));
      expect(screen.getByText("Launch settings couldn't be saved.")).toBeTruthy();
    });

    it('moves focus to the confirmation and back to the runner afterwards', async () => {
      await mount();
      fireEvent.click(screen.getByRole('radio', { name: 'Proton 9' }));
      await screen.findByRole('button', { name: 'Use it anyway' });
      expect(nav.setFocus).toHaveBeenCalledWith('launch-settings::confirm');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(nav.setFocus).toHaveBeenLastCalledWith('launch-settings::runner::proton-9'));
    });

    it('refocuses a stable control after a Reset button unmounts', async () => {
      await mount(view({ userLayer: { toggles: { mangohud: true } },
        toggles: view().toggles.map(t => t.id === 'mangohud' ? { ...t, on: true } : t) }));
      setUser.mockResolvedValueOnce({ ok: true, view: view() });
      fireEvent.click(screen.getByRole('button', { name: 'Reset MangoHud overlay' }));
      await waitFor(() => expect(nav.setFocus).toHaveBeenCalledWith('launch-settings::toggle::mangohud'));
    });

    it('Escape leaves a text field and refocuses its key', async () => {
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
      const input = screen.getByLabelText('Variable name');
      input.focus();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(document.activeElement).not.toBe(input);
      expect(nav.setFocus).toHaveBeenCalledWith('launch-settings::env::name');
    });

    it('shows a short line when the view cannot be loaded', async () => {
      viewFn.mockRejectedValue(new Error('x'));
      render(<LaunchSettings store="gog" gameId="123" />);
      expect(await screen.findByText("Launch settings couldn't be loaded.")).toBeTruthy();
    });

    it('Advanced uses aria-expanded', async () => {
      await mount();
      expect(screen.getByRole('button', { name: 'Advanced (show)' }).getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(screen.getByRole('button', { name: 'Advanced (show)' }));
      expect(screen.getByRole('button', { name: 'Advanced (hide)' }).getAttribute('aria-expanded')).toBe('true');
    });

    it('restores DOM focus to the triggering control after a failed save', async () => {
      setUser.mockResolvedValueOnce({ ok: false, code: 'busy', message: 'busy' });
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'MangoHud overlay' }));
      await waitFor(() => expect(nav.setFocus).toHaveBeenCalledWith('launch-settings::toggle::mangohud'));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'MangoHud overlay' })));
    });
  });
});

describe('launchSettingsFirstFocusKey', () => {
  const view = (over: Partial<LaunchProfileView>) => ({ runners: [], toggles: [], ...over }) as unknown as LaunchProfileView;
  const r = (id: string, current = false) => ({ id, label: id, capabilities: [], interim: false, current, downgrade: false });
  it('is the chosen build: the pending one, else the installed one, else the first', () => {
    expect(launchSettingsFirstFocusKey(view({ runners: [r('a'), r('b', true)] }))).toBe('launch-settings::runner::b');
    expect(launchSettingsFirstFocusKey(view({ runners: [r('a'), r('b', true), r('c')], pendingRunner: 'c' }))).toBe('launch-settings::runner::c');
    expect(launchSettingsFirstFocusKey(view({ runners: [r('a'), r('b')] }))).toBe('launch-settings::runner::a');
  });
  it('falls back to the first toggle, then Advanced, when there is no build picker', () => {
    expect(launchSettingsFirstFocusKey(view({ toggles: [{ id: 'mangohud' }] as never }))).toBe('launch-settings::toggle::mangohud');
    expect(launchSettingsFirstFocusKey(view({}))).toBe('launch-settings::advanced');
  });
});
