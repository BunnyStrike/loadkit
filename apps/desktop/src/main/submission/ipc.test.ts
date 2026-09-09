import { describe, expect, it, vi } from 'vitest';
import { registerSubmissionIpc } from './ipc';

function harness() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  const ipcMain = { handle: (ch: string, fn: never) => handlers.set(ch, fn) };
  return { handlers, ipcMain };
}

describe('registerSubmissionIpc', () => {
  it('returns the observed context', async () => {
    const { handlers, ipcMain } = harness();
    registerSubmissionIpc({ ipcMain: ipcMain as never, context: () => ({ appVersion: '0.1.37', platform: 'linux', deviceClass: 'steam-machine', launcher: 'steam', presentation: 'desktop' }), reporter: { send: async () => ({ ok: true }) } });
    expect(await handlers.get('loadkit:submission:context')!({})).toMatchObject({ deviceClass: 'steam-machine' });
  });

  it('sends a draft through the reporter', async () => {
    const { handlers, ipcMain } = harness();
    const send = vi.fn(async () => ({ ok: true as const }));
    registerSubmissionIpc({ ipcMain: ipcMain as never, context: () => ({ appVersion: '0.1.37', platform: 'linux', deviceClass: 'd', launcher: 'steam', presentation: 'desktop' }), reporter: { send } });
    const draft = { kind: 'game-fix', body: 'x', gameName: null, gameSlug: null, links: [], contact: null };
    expect(await handlers.get('loadkit:submission:send')!({}, draft)).toEqual({ ok: true });
    expect(send).toHaveBeenCalledOnce();
  });

  it('refuses a draft with an empty body without calling the network', async () => {
    const { handlers, ipcMain } = harness();
    const send = vi.fn();
    registerSubmissionIpc({ ipcMain: ipcMain as never, context: () => null, reporter: { send: send as never } });
    const out = await handlers.get('loadkit:submission:send')!({}, { kind: 'game-fix', body: '   ', gameName: null, gameSlug: null, links: [], contact: null });
    expect(out).toEqual({ ok: false, error: 'empty' });
    expect(send).not.toHaveBeenCalled();
  });
});
