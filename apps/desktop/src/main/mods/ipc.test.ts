import { expect, it, vi } from 'vitest';
import { registerModsIpc } from './ipc';
import type { ModsApi } from '../../shared/mods';
it('rejects subframes, foreign senders, renderer paths and extra arguments', () => {
  const handlers = new Map<string, (e: never, ...args: unknown[]) => unknown>();
  const prepare = vi.fn();
  registerModsIpc(
    { handle: (key, fn) => handlers.set(key, fn) },
    { prepare } as unknown as ModsApi,
    (id) => id === 1,
  );
  const main = {};
  const event = { sender: { id: 1, mainFrame: main }, senderFrame: main };
  const handler = handlers.get('loadkit:mods:prepare')!;
  expect(() =>
    handler({ ...event, senderFrame: {} } as never, 'a'.repeat(64), 'they-hunger', 'install'),
  ).toThrow();
  expect(() =>
    handler(
      { ...event, sender: { id: 2, mainFrame: main } } as never,
      'a'.repeat(64),
      'they-hunger',
      'install',
    ),
  ).toThrow();
  expect(() => handler(event as never, '/games/Half Life', 'they-hunger', 'install')).toThrow();
  expect(() => handler(event as never, 'a'.repeat(64), 'they-hunger', 'install', { path: '/etc' })).toThrow();
  expect(prepare).not.toHaveBeenCalled();
  handler(event as never, 'a'.repeat(64), 'they-hunger', 'install');
  expect(prepare).toHaveBeenCalledOnce();
});
