import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, expect, it, vi } from 'vitest';
import { ManagedModPanel } from './ManagedModPanel';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { STEAM_CHANGE_COPY, type ModsApi, type ModView } from '@shared/mods';
import type { PlatformInfo } from '@shared/types';
import { platformAtom } from '../input/inputMode';
import { NOT_INSTALLED_NOTICE, pendingModInstallAtom, pendingModPlayAtom } from '../lib/modPlay';
vi.mock('@noriginmedia/norigin-spatial-navigation', () => ({
  useFocusable: () => ({ ref: { current: null }, focused: false, focusKey: 'test' }),
  setFocus: vi.fn(),
  getCurrentFocusKey: () => undefined,
  doesFocusableExist: () => true,
}));
vi.mock('../lib/useFocusScroll', () => ({ useFocusScroll: () => vi.fn() }));
vi.mock('../lib/useHoverFocus', () => ({ useHoverFocus: () => vi.fn() }));
let api: ModsApi;
const view: ModView = {
  installationId: 'a'.repeat(64),
  modId: 'they-hunger',
  title: 'They Hunger',
  status: 'unsupported',
  reason: 'This release uses Windows game libraries.',
  canImport: false,
  canLaunch: false,
  canRemove: false,
  canRecover: false,
  inSteam: false,
  catalogState: 'listed',
};
beforeEach(() => {
  api = {
    list: vi.fn().mockResolvedValue([view]),
    openSource: vi.fn().mockResolvedValue(undefined),
    prepare: vi
      .fn()
      .mockResolvedValue({
        token: 'preview',
        add: 0,
        replace: 0,
        remove: 1,
        requiredBytes: 0,
        paths: ['Hunger/a'],
        conflicts: [],
      }),
    commit: vi.fn().mockResolvedValue({ ok: true, state: 'removed' }),
    cancel: vi.fn().mockResolvedValue(undefined),
    recover: vi.fn(),
    launch: vi.fn(),
    chooseSteamRoot: vi.fn(),
    configureSteam: vi.fn().mockResolvedValue({ ok: true }),
    steamChangeResult: vi.fn().mockResolvedValue(null),
    dismissSteamChangeResult: vi.fn().mockResolvedValue(undefined),
    addToSteam: vi.fn().mockResolvedValue({ ok: true, restarting: false }),
    removeFromSteam: vi.fn().mockResolvedValue({ ok: true, restarting: false }),
    onPlayRequest: vi.fn(() => () => {}),
    cancelDownload: vi.fn().mockResolvedValue(undefined),
    catalogStatus: vi.fn().mockResolvedValue({ failing: false }),
    resetCatalog: vi.fn().mockResolvedValue(undefined),
    libraryMods: vi.fn().mockResolvedValue([]),
    modDevices: vi.fn().mockResolvedValue([]),
    addToLibrary: vi.fn().mockResolvedValue(undefined),
    removeFromLibrary: vi.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { mods: api } });
});
it('shows an unsupported reason and a source link without install or Play controls', async () => {
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('This release uses Windows game libraries.');
  expect(screen.queryByText('Import archive')).not.toBeInTheDocument();
  expect(screen.queryByText('Play They Hunger')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Get mod archive'));
  await waitFor(() => expect(api.openSource).toHaveBeenCalledWith('they-hunger'));
});
it('previews removal and consumes a confirmation only once even with repeated activation', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  await screen.findByText('Confirm removal');
  expect(api.commit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm removal'));
  await waitFor(() => expect(api.commit).toHaveBeenCalledTimes(1));
  expect(api.commit).toHaveBeenCalledWith('preview', false); // no restart was announced, so none was agreed to
});
it('cancels a preview when leaving the screen', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true }]);
  const mounted = render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  await screen.findByText('Confirm removal');
  mounted.unmount();
  expect(api.cancel).toHaveBeenCalledWith('preview');
});
it('downloads from the publisher as the main install action', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Download and install'));
  await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(view.installationId, 'they-hunger', 'install', 'download'));
  expect(screen.getByText('Use a file I downloaded')).toBeInTheDocument();
});
it('lists Steam setup steps and sets Steam up when Loadkit safely can', async () => {
  const setup = {
    steps: [
      { id: 'proton' as const, done: false, label: 'Choose Proton 11.0' },
      { id: 'launch-options' as const, done: true, label: 'Clear launch options' },
    ],
    canConfigure: true,
    steamRunning: false,
  };
  vi.mocked(api.list).mockResolvedValue([{ ...view, setup }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  expect(await screen.findByText('Choose Proton 11.0')).toBeInTheDocument();
  expect(screen.getByText('Done:')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Set up Steam for me'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledWith(view.installationId, 'they-hunger', false));
});
it('asks for the change in Steam while Steam is running', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton 11.0' }], canConfigure: false, steamRunning: true };
  vi.mocked(api.list).mockResolvedValue([{ ...view, setup }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  expect(await screen.findByText(/Make these changes in Steam/)).toBeInTheDocument();
  expect(screen.queryByText('Set up Steam for me')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Check again'));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
});
it('offers to cancel while downloading', async () => {
  let finish: (v: null) => void = () => {};
  vi.mocked(api.prepare).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Download and install'));
  fireEvent.click(await screen.findByText('Cancel download'));
  expect(api.cancelDownload).toHaveBeenCalledOnce();
  finish(null);
  await waitFor(() => expect(screen.queryByText('Cancel download')).not.toBeInTheDocument());
});
it('says when a mod plays with keyboard and mouse only', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, input: 'keyboard-mouse' }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  expect(await screen.findByText(/Keyboard and mouse only/)).toBeInTheDocument();
});
it('shows only They Hunger here and says plainly when a download was refused', async () => {
  vi.mocked(api.list).mockResolvedValue([
    { ...view, status: 'absent', canImport: true, canDownload: true },
    { ...view, modId: 'fake-mod', title: 'Fake Mod', status: 'absent', canImport: true },
  ]);
  vi.mocked(api.prepare).mockResolvedValue({
    ok: false,
    state: 'conflict',
    reason: "The download changed or isn't available. Loadkit didn't install anything.",
  });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('Download and install');
  expect(screen.queryByText(/Fake Mod/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Download and install'));
  await screen.findByText("The download changed or isn't available. Loadkit didn't install anything.");
  expect(screen.queryByText('Confirm removal')).not.toBeInTheDocument();
});
it('says plainly what differs when Play is offered on a setup that was not tested', async () => {
  vi.mocked(api.list).mockResolvedValue([
    { ...view, status: 'installed', canLaunch: true, canRemove: true, reason: undefined, tested: { tested: false, differs: ['Half-Life version', 'Proton version'] } },
  ]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  expect(await screen.findByText('Not tested on your setup yet: Half-Life version, Proton version differ from what we tested. It may still work.')).toBeInTheDocument();
  expect(screen.getByText('Play They Hunger')).toBeInTheDocument();
});
it('shows no note for a tested setup, or when Play is not offered', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canLaunch: true, canRemove: true, reason: undefined, tested: { tested: true } }]);
  const first = render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('Play They Hunger');
  expect(screen.queryByText(/Not tested on your setup/)).not.toBeInTheDocument();
  first.unmount();
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canLaunch: false, canRemove: true, tested: { tested: false, differs: ['mod files'] } }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('Remove mod');
  expect(screen.queryByText(/Not tested on your setup/)).not.toBeInTheDocument();
});

const needsSteam = (steamRunning: boolean): ModView => ({
  ...view,
  setup: { steps: [{ id: 'proton', done: false, label: 'Choose Proton' }], canConfigure: true, steamRunning },
});
const askFirst = { ok: false, needsRestart: true, reason: STEAM_CHANGE_COPY.confirm };
it('asks before restarting Steam, with Cancel focused first, and changes nothing on Cancel', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(true)]);
  vi.mocked(api.configureSteam).mockResolvedValue(askFirst);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
  expect(screen.getByText('Restart')).toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('managed-mod-steam-cancel'));
  expect(api.configureSteam).toHaveBeenCalledTimes(1);
  expect(api.configureSteam).toHaveBeenCalledWith(view.installationId, 'they-hunger', false);
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-configure-${view.installationId}`));
  expect(api.configureSteam).toHaveBeenCalledTimes(1); // Cancel changed nothing
});
it('restarts Steam only after Restart (consent sent to main), and says Loadkit is about to restart too', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(true)]);
  vi.mocked(api.configureSteam).mockResolvedValueOnce(askFirst).mockResolvedValue({ ok: true, restarting: true });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  fireEvent.click(await screen.findByText('Restart'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenLastCalledWith(view.installationId, 'they-hunger', true));
  await screen.findByText(/Restarting Steam/);
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
});
it('asks whenever main says so, even if the list said Steam was closed (stale renderer state)', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(false)]);
  vi.mocked(api.configureSteam).mockResolvedValue(askFirst);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
});
it('never asks when main made the change without a restart', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(true)]); // stale: Steam has since been closed
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledOnce());
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
});
const installedView = { ...view, status: 'installed' as const, canRemove: true };
it('tells the person a removal will restart Steam before they confirm it, and sends their agreement', async () => {
  vi.mocked(api.list).mockResolvedValue([installedView]);
  vi.mocked(api.prepare).mockResolvedValue({ token: 'preview', add: 0, replace: 0, remove: 1, requiredBytes: 0, paths: ['Hunger/a'], conflicts: [], restartsSteam: true });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('managed-mod-cancel'));
  expect(api.commit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm removal'));
  await waitFor(() => expect(api.commit).toHaveBeenCalledWith('preview', true));
});
it('does not remove anything on a stale preview, but shows the sentence and waits for a second confirm', async () => {
  vi.mocked(api.list).mockResolvedValue([installedView]);
  vi.mocked(api.commit).mockResolvedValueOnce({ ok: false, state: 'conflict', needsRestart: true, reason: STEAM_CHANGE_COPY.confirm });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  fireEvent.click(await screen.findByText('Confirm removal'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
  expect(api.commit).toHaveBeenCalledTimes(1);
  expect(api.cancel).not.toHaveBeenCalled(); // the preview is still there to confirm
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('managed-mod-cancel')); // agreeing to a restart is deliberate: Cancel first
  fireEvent.click(screen.getByText('Confirm removal'));
  await waitFor(() => expect(api.commit).toHaveBeenLastCalledWith('preview', true));
  expect(api.commit).toHaveBeenCalledTimes(2);
});
it('sets Steam up straight away, with no question, when Steam is closed', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(false)]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledOnce());
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
});
it('no longer reads the Steam change outcome itself: that belongs to the app-level notice', async () => {
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('Get mod archive');
  expect(api.steamChangeResult).not.toHaveBeenCalled();
});

const playable = { ...view, status: 'installed' as const, canLaunch: true, canRemove: true, reason: undefined };
const withStore = (store = createStore()) => render(<Provider store={store}><ManagedModPanel gameKey="steam:70" modId="they-hunger" /></Provider>);

it('offers Add to Steam for an installed mod, adds it, and says so', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Add to Steam'));
  await waitFor(() => expect(api.addToSteam).toHaveBeenCalledWith('they-hunger', { allowRestart: false }));
  expect(await screen.findByText('Added to Steam.')).toBeInTheDocument();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.removeFromSteam).not.toHaveBeenCalled();
});
it('shows Remove from Steam when the mod already has its tile, and removes it', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...playable, inSteam: true }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  expect(screen.queryByText('Add to Steam')).not.toBeInTheDocument();
  fireEvent.click(await screen.findByText('Remove from Steam'));
  await waitFor(() => expect(api.removeFromSteam).toHaveBeenCalledWith('they-hunger', { allowRestart: false }));
  expect(await screen.findByText('Removed from Steam.')).toBeInTheDocument();
});
it('mentions it when the tile went in without artwork, and shows a refusal in its own words', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  vi.mocked(api.addToSteam).mockResolvedValueOnce({ ok: true, restarting: false, note: 'Added without artwork.' });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Add to Steam'));
  expect(await screen.findByText('Added to Steam. Added without artwork.')).toBeInTheDocument();
  vi.mocked(api.addToSteam).mockResolvedValueOnce({ ok: false, reason: 'Loadkit is running from a versioned file, so a Steam tile would stop working after the next update. Rename it to Loadkit-x86_64.AppImage first.' });
  fireEvent.click(screen.getByText('Add to Steam'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Rename it to Loadkit-x86_64.AppImage first.');
});
it('asks before restarting Steam for a tile, with Cancel focused first, then retries with the person’s agreement', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  vi.mocked(api.addToSteam).mockResolvedValueOnce({ needsRestart: true }).mockResolvedValueOnce({ needsRestart: true }).mockResolvedValue({ ok: true, restarting: true });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Add to Steam'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('managed-mod-tile-cancel'));
  expect(api.addToSteam).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-tile-${view.installationId}`));
  expect(api.addToSteam).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Add to Steam'));
  fireEvent.click(await screen.findByText('Restart'));
  await waitFor(() => expect(api.addToSteam).toHaveBeenLastCalledWith('they-hunger', { allowRestart: true }));
  await screen.findByText(/Restarting Steam/);
});
it('asks the same way before removing a tile while Steam runs', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...playable, inSteam: true }]);
  vi.mocked(api.removeFromSteam).mockResolvedValueOnce({ needsRestart: true }).mockResolvedValue({ ok: true, restarting: true });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove from Steam'));
  fireEvent.click(await screen.findByText('Restart'));
  await waitFor(() => expect(api.removeFromSteam).toHaveBeenLastCalledWith('they-hunger', { allowRestart: true }));
});
it('offers no tile button for a mod that is not installed, or off SteamOS', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  const first = render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  await screen.findByText('Download and install');
  expect(screen.queryByText('Add to Steam')).not.toBeInTheDocument();
  first.unmount();
  vi.mocked(api.list).mockResolvedValue([playable]);
  const store = createStore();
  store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin' } as PlatformInfo);
  withStore(store);
  await screen.findByText('Play They Hunger');
  expect(screen.queryByText('Add to Steam')).not.toBeInTheDocument();
});
it('says in the removal preview that the mod’s Steam tile goes too', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...playable, inSteam: true }]);
  vi.mocked(api.prepare).mockResolvedValue({ token: 'preview', add: 0, replace: 0, remove: 1, requiredBytes: 0, paths: ['Hunger/a'], conflicts: [], removesSteamTile: true });
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  expect(await screen.findByText('Its Steam tile will be removed too.')).toBeInTheDocument();
});

const asked = (modId = 'they-hunger', at = Date.now()) => {
  const store = createStore();
  store.set(pendingModPlayAtom, { modId, at });
  return store;
};
it('presses Play through the Play button’s own handler when a Steam tile asks for the mod, once', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  vi.mocked(api.launch).mockResolvedValue({ ok: true });
  const store = asked();
  withStore(store);
  await waitFor(() => expect(api.launch).toHaveBeenCalledWith(view.installationId, 'they-hunger'));
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-play-${view.installationId}`));
  expect(store.get(pendingModPlayAtom)).toBeNull();
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  expect(api.launch).toHaveBeenCalledTimes(1);
});
it('shows a refused launch like a pressed Play would', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  vi.mocked(api.launch).mockResolvedValue({ ok: false, reason: 'Cannot confirm Half-Life is closed.' });
  withStore(asked());
  expect(await screen.findByRole('alert')).toHaveTextContent('Cannot confirm Half-Life is closed.');
});
it('shows Setup instead of playing when the mod is not ready, and lands focus on Setup', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton 11.0' }], canConfigure: true, steamRunning: false };
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true, setup }]);
  withStore(asked());
  expect(await screen.findByText('Choose Proton 11.0')).toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-configure-${view.installationId}`));
  expect(api.launch).not.toHaveBeenCalled();
});
it('lands on Check again when Setup has to be done in Steam, and on Restore when a change was interrupted', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton 11.0' }], canConfigure: false, steamRunning: true };
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', setup }]);
  const first = withStore(asked());
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-recheck-${view.installationId}`));
  first.unmount();
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'recovery-needed', canRecover: true }]);
  withStore(asked());
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-recover-${view.installationId}`));
  expect(api.launch).not.toHaveBeenCalled();
});
it('says the mod isn’t installed, without playing or throwing, for one that is absent here or not known', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  const first = withStore(asked());
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-download-${view.installationId}`));
  first.unmount();
  vi.mocked(api.list).mockResolvedValue([playable]);
  withStore(asked('poke646'));
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  expect(api.launch).not.toHaveBeenCalled();
});
it('ignores a request that has gone stale, so opening the page later never starts a game by surprise', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  const store = asked('they-hunger', Date.now() - 5 * 60 * 1000);
  withStore(store);
  await screen.findByText('Play They Hunger');
  expect(api.launch).not.toHaveBeenCalled();
  expect(store.get(pendingModPlayAtom)).toBeNull();
});
it('does nothing about play requests when there is none', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  withStore();
  await screen.findByText('Play They Hunger');
  expect(api.launch).not.toHaveBeenCalled();
});
it('also answers a request that comes in while the mods are already on screen', async () => {
  vi.mocked(api.list).mockResolvedValue([playable]);
  vi.mocked(api.launch).mockResolvedValue({ ok: true });
  const store = createStore();
  withStore(store);
  await screen.findByText('Play They Hunger');
  expect(api.launch).not.toHaveBeenCalled();
  act(() => store.set(pendingModPlayAtom, { modId: 'they-hunger', at: Date.now() }));
  await waitFor(() => expect(api.launch).toHaveBeenCalledTimes(1));
});
it('drops a request when the mods could not be loaded, rather than keeping it for later', async () => {
  vi.mocked(api.list).mockRejectedValue(new Error('no steam'));
  const store = asked();
  withStore(store);
  expect(await screen.findByRole('alert')).toHaveTextContent('Mod information is unavailable');
  expect(store.get(pendingModPlayAtom)).toBeNull();
  expect(api.launch).not.toHaveBeenCalled();
});

it('offers Update when a newer release can be fetched, and Repair when the installed one is current; both fetch from the publisher', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...playable, canLaunch: false, canDownload: true, reason: 'A newer version of They Hunger is available. Update it before playing.' }]);
  const first = render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Update'));
  await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(view.installationId, 'they-hunger', 'update', 'download'));
  expect(screen.queryByText('Repair')).not.toBeInTheDocument();
  first.unmount();
  vi.mocked(api.prepare).mockClear();
  vi.mocked(api.list).mockResolvedValue([{ ...playable, canDownload: true }]);
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" />);
  fireEvent.click(await screen.findByText('Repair'));
  await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(view.installationId, 'they-hunger', 'update', 'download'));
  expect(screen.queryByText('Update')).not.toBeInTheDocument();
});
it('shows the controls the page hands it beside its own, and for a mod it cannot find still offers the source and those controls', async () => {
  vi.mocked(api.list).mockResolvedValue([]);
  render(<ManagedModPanel gameKey="steam:70" modId="poke646" extraActions={<button>In library</button>} />);
  expect(await screen.findByText('Get mod archive')).toBeInTheDocument();
  expect(screen.getByText('In library')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Get mod archive'));
  await waitFor(() => expect(api.openSource).toHaveBeenCalledWith('poke646'));
});
it('tells the page when something it shows may have changed, after a removal', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true }]);
  const onChanged = vi.fn();
  render(<ManagedModPanel gameKey="steam:70" modId="they-hunger" onChanged={onChanged} />);
  fireEvent.click(await screen.findByText('Remove mod'));
  fireEvent.click(await screen.findByText('Confirm removal'));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});
it('goes straight to the install preview, once, for an Install on this device request that is about this mod and fresh', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  const store = createStore();
  store.set(pendingModInstallAtom, { modId: 'they-hunger', at: Date.now() });
  withStore(store);
  await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(view.installationId, 'they-hunger', 'install', 'download'));
  expect(store.get(pendingModInstallAtom)).toBeNull();
  expect(api.prepare).toHaveBeenCalledTimes(1);
  expect(api.commit).not.toHaveBeenCalled();
});
it('ignores an install request for another mod or an old one', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  const other = createStore();
  other.set(pendingModInstallAtom, { modId: 'poke646', at: Date.now() });
  const first = withStore(other);
  await screen.findByText('Download and install');
  expect(api.prepare).not.toHaveBeenCalled();
  first.unmount();
  const stale = createStore();
  stale.set(pendingModInstallAtom, { modId: 'they-hunger', at: Date.now() - 5 * 60 * 1000 });
  withStore(stale);
  await screen.findByText('Download and install');
  expect(api.prepare).not.toHaveBeenCalled();
  expect(stale.get(pendingModInstallAtom)).toBeNull();
});
