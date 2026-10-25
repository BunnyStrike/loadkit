import { act, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider, useAtomValue } from 'jotai';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LibraryGame, OwnedLibraryGame } from '@shared/types';
import { modPlayNoticeAtom, NOT_INSTALLED_NOTICE, pendingModPlayAtom, usePlayRequests } from './modPlay';

const halfLife = { installed: { store: 'steam', appId: '70', name: 'Half-Life', installDir: '/g' } } as unknown as LibraryGame;
const owned = { installed: null, owned: { store: 'steam', appId: '70', name: 'Half-Life' } } as unknown as OwnedLibraryGame;
const other = { installed: { store: 'steam', appId: '10', name: 'Counter-Strike', installDir: '/c' } } as unknown as LibraryGame;

let deliver: (modId: string) => void;
const stop = vi.fn();
const onPlayRequest = vi.fn((cb: (modId: string) => void) => { deliver = cb; return stop; });
const getGameLibrary = vi.fn();
beforeEach(() => {
  stop.mockClear();
  onPlayRequest.mockClear();
  getGameLibrary.mockReset().mockResolvedValue([other, halfLife]);
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { mods: { onPlayRequest }, getGameLibrary } });
});

function Probe({ open }: { open(entry: LibraryGame): void }) {
  usePlayRequests(open);
  return <p>{useAtomValue(modPlayNoticeAtom)}</p>;
}
const mount = (open = vi.fn()) => {
  const store = createStore();
  const view = render(<Provider store={store}><Probe open={open} /></Provider>);
  return { store, open, ...view };
};

it('opens Half-Life’s mods and remembers which mod to play, once per request', async () => {
  const { store, open } = mount();
  expect(onPlayRequest).toHaveBeenCalledOnce();
  await act(async () => deliver('they-hunger'));
  await waitFor(() => expect(open).toHaveBeenCalledWith(halfLife));
  expect(open).toHaveBeenCalledOnce();
  expect(store.get(pendingModPlayAtom)).toMatchObject({ modId: 'they-hunger' });
  expect(store.get(modPlayNoticeAtom)).toBe('');
});

it('says plainly that the mod isn’t installed when Half-Life isn’t, and opens nothing', async () => {
  getGameLibrary.mockResolvedValue([other, owned]);
  const { store, open } = mount();
  await act(async () => deliver('they-hunger'));
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  expect(NOT_INSTALLED_NOTICE).toBe("That mod isn't installed on this device.");
  expect(open).not.toHaveBeenCalled();
  expect(store.get(pendingModPlayAtom)).toBeNull();
});

it('does not throw when the library cannot be read', async () => {
  getGameLibrary.mockRejectedValue(new Error('offline'));
  const { open } = mount();
  await act(async () => deliver('they-hunger'));
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
});

it('stops listening when it goes away, and ignores a request that arrives after', async () => {
  const { open, unmount } = mount();
  unmount();
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => deliver('they-hunger'));
  expect(open).not.toHaveBeenCalled();
});

it('is quiet when the bridge has no play-request support', () => {
  Object.defineProperty(window, 'loadkit', { configurable: true, value: { mods: {} } });
  expect(() => mount()).not.toThrow();
});
