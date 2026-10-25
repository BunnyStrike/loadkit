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
it('accepts only the two known install sources and an exact Steam-setup request', () => {
  const handlers = new Map<string, (e: never, ...args: unknown[]) => unknown>();
  const prepare = vi.fn(), configureSteam = vi.fn(), cancelDownload = vi.fn();
  registerModsIpc({ handle: (key, fn) => handlers.set(key, fn) }, { prepare, configureSteam, cancelDownload } as unknown as ModsApi, (id) => id === 1);
  const main = {};
  const event = { sender: { id: 1, mainFrame: main }, senderFrame: main } as never;
  const id = 'a'.repeat(64);
  handlers.get('loadkit:mods:prepare')!(event, id, 'they-hunger', 'install', 'download');
  expect(prepare).toHaveBeenLastCalledWith(id, 'they-hunger', 'install', 'download');
  expect(() => handlers.get('loadkit:mods:prepare')!(event, id, 'they-hunger', 'install', 'https://example.com/x.7z')).toThrow();
  handlers.get('loadkit:mods:configureSteam')!(event, id, 'they-hunger');
  expect(configureSteam).toHaveBeenCalledWith(id, 'they-hunger');
  handlers.get('loadkit:mods:configureSteam')!(event, id, 'they-hunger', true);
  expect(configureSteam).toHaveBeenLastCalledWith(id, 'they-hunger', true);
  expect(() => handlers.get('loadkit:mods:configureSteam')!(event, id, 'they-hunger', 'proton_9')).toThrow();
  expect(() => handlers.get('loadkit:mods:configureSteam')!(event, id, 'they-hunger', true, 'x')).toThrow();
  handlers.get('loadkit:mods:cancelDownload')!(event);
  expect(cancelDownload).toHaveBeenCalledOnce();
  const steamChangeResult = vi.fn(), dismissSteamChangeResult = vi.fn();
  registerModsIpc({ handle: (key, fn) => handlers.set(key, fn) }, { steamChangeResult, dismissSteamChangeResult } as unknown as ModsApi, (id) => id === 1);
  handlers.get('loadkit:mods:steamChangeResult')!(event);
  handlers.get('loadkit:mods:dismissSteamChangeResult')!(event);
  expect(steamChangeResult).toHaveBeenCalledOnce();
  expect(dismissSteamChangeResult).toHaveBeenCalledOnce();
  expect(() => handlers.get('loadkit:mods:steamChangeResult')!(event, 'x')).toThrow();
  expect(() => handlers.get('loadkit:mods:cancelDownload')!(event, 'x')).toThrow();
});
it('accepts any catalog mod id but never a path, a different case or an unlisted shape', () => {
  const handlers = new Map<string, (e: never, ...args: unknown[]) => unknown>();
  const launch = vi.fn(), recover = vi.fn(), openSource = vi.fn(), prepare = vi.fn();
  registerModsIpc({ handle: (key, fn) => handlers.set(key, fn) }, { launch, recover, openSource, prepare } as unknown as ModsApi, (id) => id === 1);
  const main = {};
  const event = { sender: { id: 1, mainFrame: main }, senderFrame: main } as never;
  const id = 'a'.repeat(64);
  for (const good of ['they-hunger', 'fake-mod', 'poke646', 'afraid-of-monsters-dc', 'a1']) {
    handlers.get('loadkit:mods:launch')!(event, id, good);
    expect(launch).toHaveBeenLastCalledWith(id, good);
  }
  handlers.get('loadkit:mods:prepare')!(event, id, 'fake-mod', 'update', 'file');
  expect(prepare).toHaveBeenLastCalledWith(id, 'fake-mod', 'update', 'file');
  launch.mockClear();
  for (const bad of ['../x', '../../etc/passwd', 'They-Hunger', 'they_hunger', '-leading', 'a', 'x'.repeat(50), 'two words', 'dir/mod', '', 7, null, { toString: () => 'they-hunger' }]) {
    expect(() => handlers.get('loadkit:mods:launch')!(event, id, bad)).toThrow();
    expect(() => handlers.get('loadkit:mods:recover')!(event, id, bad)).toThrow();
  }
  expect(() => handlers.get('loadkit:mods:openSource')!(event, '../x')).toThrow();
  expect(() => handlers.get('loadkit:mods:openSource')!(event, 'They-Hunger')).toThrow();
  handlers.get('loadkit:mods:openSource')!(event, 'poke646');
  expect(openSource).toHaveBeenCalledWith('poke646');
  expect(launch).not.toHaveBeenCalled();
  expect(recover).not.toHaveBeenCalled();
});
it('exposes the mods catalog status and reset to trusted callers only, with no arguments', () => {
  const handlers = new Map<string, (e: never, ...args: unknown[]) => unknown>();
  const catalogStatus = vi.fn(), resetCatalog = vi.fn();
  registerModsIpc({ handle: (key, fn) => handlers.set(key, fn) }, { catalogStatus, resetCatalog } as unknown as ModsApi, (id) => id === 1);
  const main = {};
  const event = { sender: { id: 1, mainFrame: main }, senderFrame: main } as never;
  handlers.get('loadkit:mods:catalogStatus')!(event);
  handlers.get('loadkit:mods:resetCatalog')!(event);
  expect(catalogStatus).toHaveBeenCalledOnce();
  expect(resetCatalog).toHaveBeenCalledOnce();
  expect(() => handlers.get('loadkit:mods:resetCatalog')!(event, 'now')).toThrow();
  expect(() => handlers.get('loadkit:mods:resetCatalog')!({ sender: { id: 2, mainFrame: main }, senderFrame: main } as never)).toThrow();
  expect(() => handlers.get('loadkit:mods:catalogStatus')!({ sender: { id: 1, mainFrame: main }, senderFrame: {} } as never)).toThrow();
  expect(resetCatalog).toHaveBeenCalledOnce();
});
it('takes the consent to restart Steam only as a boolean, with the preview token', () => {
  const handlers = new Map<string, (e: never, ...args: unknown[]) => unknown>();
  const commit = vi.fn();
  registerModsIpc({ handle: (key, fn) => handlers.set(key, fn) }, { commit } as unknown as ModsApi, (id) => id === 1);
  const main = {};
  const event = { sender: { id: 1, mainFrame: main }, senderFrame: main } as never;
  const token = '123e4567-e89b-42d3-a456-426614174000';
  handlers.get('loadkit:mods:commit')!(event, token);
  expect(commit).toHaveBeenLastCalledWith(token);
  handlers.get('loadkit:mods:commit')!(event, token, true);
  expect(commit).toHaveBeenLastCalledWith(token, true);
  expect(() => handlers.get('loadkit:mods:commit')!(event, token, 'yes')).toThrow();
});
