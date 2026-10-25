import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ManagedModPanel } from './ManagedModPanel';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { STEAM_CHANGE_COPY, type ModsApi, type ModView } from '@shared/mods';
vi.mock('@noriginmedia/norigin-spatial-navigation', () => ({
  useFocusable: () => ({ ref: { current: null }, focused: false, focusKey: 'test' }),
  setFocus: vi.fn(),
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
    cancelDownload: vi.fn().mockResolvedValue(undefined),
    catalogStatus: vi.fn().mockResolvedValue({ failing: false }),
    resetCatalog: vi.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { mods: api } });
});
it('shows an unsupported reason and a source link without install or Play controls', async () => {
  render(<ManagedModPanel gameKey="steam:70" />);
  await screen.findByText('This release uses Windows game libraries.');
  expect(screen.queryByText('Import archive')).not.toBeInTheDocument();
  expect(screen.queryByText('Play They Hunger')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Get mod archive'));
  await waitFor(() => expect(api.openSource).toHaveBeenCalledWith('they-hunger'));
});
it('previews removal and consumes a confirmation only once even with repeated activation', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true }]);
  render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  await screen.findByText('Confirm removal');
  expect(api.commit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm removal'));
  await waitFor(() => expect(api.commit).toHaveBeenCalledTimes(1));
  expect(api.commit).toHaveBeenCalledWith('preview');
});
it('cancels a preview when leaving the screen', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canRemove: true }]);
  const mounted = render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Remove mod'));
  await screen.findByText('Confirm removal');
  mounted.unmount();
  expect(api.cancel).toHaveBeenCalledWith('preview');
});
it('downloads from the publisher as the main install action', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  render(<ManagedModPanel gameKey="steam:70" />);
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
  render(<ManagedModPanel gameKey="steam:70" />);
  expect(await screen.findByText('Choose Proton 11.0')).toBeInTheDocument();
  expect(screen.getByText('Done:')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Set up Steam for me'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledWith(view.installationId, 'they-hunger'));
});
it('asks for the change in Steam while Steam is running', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton 11.0' }], canConfigure: false, steamRunning: true };
  vi.mocked(api.list).mockResolvedValue([{ ...view, setup }]);
  render(<ManagedModPanel gameKey="steam:70" />);
  expect(await screen.findByText(/Make these changes in Steam/)).toBeInTheDocument();
  expect(screen.queryByText('Set up Steam for me')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Check again'));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
});
it('offers to cancel while downloading', async () => {
  let finish: (v: null) => void = () => {};
  vi.mocked(api.prepare).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'absent', canImport: true, canDownload: true }]);
  render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Download and install'));
  fireEvent.click(await screen.findByText('Cancel download'));
  expect(api.cancelDownload).toHaveBeenCalledOnce();
  finish(null);
  await waitFor(() => expect(screen.queryByText('Cancel download')).not.toBeInTheDocument());
});
it('says when a mod plays with keyboard and mouse only', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, input: 'keyboard-mouse' }]);
  render(<ManagedModPanel gameKey="steam:70" />);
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
  render(<ManagedModPanel gameKey="steam:70" />);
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
  render(<ManagedModPanel gameKey="steam:70" />);
  expect(await screen.findByText('Not tested on your setup yet: Half-Life version, Proton version differ from what we tested. It may still work.')).toBeInTheDocument();
  expect(screen.getByText('Play They Hunger')).toBeInTheDocument();
});
it('shows no note for a tested setup, or when Play is not offered', async () => {
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canLaunch: true, canRemove: true, reason: undefined, tested: { tested: true } }]);
  const first = render(<ManagedModPanel gameKey="steam:70" />);
  await screen.findByText('Play They Hunger');
  expect(screen.queryByText(/Not tested on your setup/)).not.toBeInTheDocument();
  first.unmount();
  vi.mocked(api.list).mockResolvedValue([{ ...view, status: 'installed', canLaunch: false, canRemove: true, tested: { tested: false, differs: ['mod files'] } }]);
  render(<ManagedModPanel gameKey="steam:70" />);
  await screen.findByText('Remove mod');
  expect(screen.queryByText(/Not tested on your setup/)).not.toBeInTheDocument();
});

const needsSteam = (steamRunning: boolean): ModView => ({
  ...view,
  setup: { steps: [{ id: 'proton', done: false, label: 'Choose Proton' }], canConfigure: true, steamRunning },
});
it('asks before restarting Steam, with Cancel focused first, and changes nothing on Cancel', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(true)]);
  render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await screen.findByText(STEAM_CHANGE_COPY.confirm);
  expect(screen.getByText('Restart')).toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith('managed-mod-steam-cancel'));
  expect(api.configureSteam).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
  await waitFor(() => expect(setFocus).toHaveBeenLastCalledWith(`managed-mod-configure-${view.installationId}`));
  expect(api.configureSteam).not.toHaveBeenCalled();
});
it('restarts Steam only after Restart, and says Loadkit is about to restart too', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(true)]);
  vi.mocked(api.configureSteam).mockResolvedValue({ ok: true, restarting: true });
  render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  fireEvent.click(await screen.findByText('Restart'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledWith(view.installationId, 'they-hunger'));
  await screen.findByText(/Restarting Steam/);
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
});
it('sets Steam up straight away, with no question, when Steam is closed', async () => {
  vi.mocked(api.list).mockResolvedValue([needsSteam(false)]);
  render(<ManagedModPanel gameKey="steam:70" />);
  fireEvent.click(await screen.findByText('Set up Steam for me'));
  await waitFor(() => expect(api.configureSteam).toHaveBeenCalledOnce());
  expect(screen.queryByText(STEAM_CHANGE_COPY.confirm)).not.toBeInTheDocument();
});
it.each([
  [{ ok: true }, STEAM_CHANGE_COPY.success],
  [{ ok: false, reason: STEAM_CHANGE_COPY.failure }, STEAM_CHANGE_COPY.failure],
])('shows the outcome of the last Steam restart once, then lets it go', async (result, copy) => {
  vi.mocked(api.steamChangeResult).mockResolvedValue(result);
  render(<ManagedModPanel gameKey="steam:70" />);
  await screen.findByText(copy);
  await waitFor(() => expect(api.dismissSteamChangeResult).toHaveBeenCalledOnce());
});
