import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ManagedModPanel } from './ManagedModPanel';
import type { ModsApi, ModView } from '@shared/mods';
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
