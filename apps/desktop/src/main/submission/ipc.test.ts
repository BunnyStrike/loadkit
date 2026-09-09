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

  // The renderer supplies the launcher (main does not know which game the panel is open on),
  // and the reporter stamps every desktop POST `contextSource: 'observed'`. That word is only
  // honest if main emits values from its OWN closed enum, so a string it does not recognise must
  // become null rather than being passed through into a permanent operator row.
  it('passes a known launcher through on BOTH channels', async () => {
    const { handlers, ipcMain } = harness();
    const context = vi.fn((_l: string | null) => null);
    registerSubmissionIpc({ ipcMain: ipcMain as never, context, reporter: { send: async () => ({ ok: true }) } });
    await handlers.get('loadkit:submission:context')!({}, 'epic');
    expect(context).toHaveBeenLastCalledWith('epic');
    await handlers.get('loadkit:submission:send')!({}, { kind: 'game-fix', body: 'x', gameName: null, gameSlug: null, links: [], contact: null }, 'gog');
    expect(context).toHaveBeenLastCalledWith('gog');
  });

  it('turns a launcher it does not recognise into null, on BOTH channels', async () => {
    const { handlers, ipcMain } = harness();
    const context = vi.fn((_l: string | null) => null);
    registerSubmissionIpc({ ipcMain: ipcMain as never, context, reporter: { send: async () => ({ ok: true }) } });
    for (const bogus of ['../../etc/passwd', 'heroic', '', 42, null, undefined, { store: 'steam' }]) {
      await handlers.get('loadkit:submission:context')!({}, bogus);
      expect(context).toHaveBeenLastCalledWith(null);
      await handlers.get('loadkit:submission:send')!({}, { kind: 'game-fix', body: 'x', gameName: null, gameSlug: null, links: [], contact: null }, bogus);
      expect(context).toHaveBeenLastCalledWith(null);
    }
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
