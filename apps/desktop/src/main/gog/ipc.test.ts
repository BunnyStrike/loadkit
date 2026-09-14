// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { registerGogIpc } from './ipc';
import type { IpcMainInvokeEvent } from 'electron';
import type { GogAccountApi } from '../../shared/gog';
it('rejects remote windows and subframes before any account operation', async () => {
  const handlers = new Map<string, (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const service = { getLibrary: vi.fn(), connect: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), refresh: vi.fn(), disconnect: vi.fn(), save: vi.fn(), disconnectEverywhere: vi.fn() };
  registerGogIpc({ handle: (name, fn) => { handlers.set(name, fn); } }, service as GogAccountApi, sender => sender.id === 1);
  const frame = {};
  for (const fn of handlers.values()) {
    await expect(async () => fn({ sender: { id: 2, mainFrame: frame }, senderFrame: frame } as IpcMainInvokeEvent)).rejects.toThrow();
    await expect(async () => fn({ sender: { id: 1, mainFrame: frame }, senderFrame: {} } as IpcMainInvokeEvent)).rejects.toThrow();
  }
  expect(Object.values(service).every(fn => fn.mock.calls.length === 0)).toBe(true);
  handlers.get('loadkit:gog:confirm')!({ sender: { id: 1, mainFrame: frame }, senderFrame: frame } as IpcMainInvokeEvent, 'candidate', true);
  expect(service.confirm).toHaveBeenCalledWith('candidate', true);
});
