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
    const send = vi.fn(async (_draft: unknown, _context: unknown) => ({ ok: true as const }));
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
    // A FRESH registration per channel, deliberately. Sharing one meant the send half re-used the
    // context the first half had just disclosed for the same resolved launcher (null), so
    // `context` was never called again and `toHaveBeenLastCalledWith` was still looking at the
    // context channel's own call - the send assertion would have passed on a send channel that
    // validated nothing at all.
    const draft = { kind: 'game-fix', body: 'x', gameName: null, gameSlug: null, links: [], contact: null };
    for (const bogus of ['../../etc/passwd', 'heroic', '', 42, null, undefined, { store: 'steam' }]) {
      const onContext = harness();
      const contextFn = vi.fn((_l: string | null) => null);
      registerSubmissionIpc({ ipcMain: onContext.ipcMain as never, context: contextFn, reporter: { send: async () => ({ ok: true }) } });
      await onContext.handlers.get('loadkit:submission:context')!({}, bogus);
      expect(contextFn.mock.calls).toEqual([[null]]);

      const onSend = harness();
      const sendContextFn = vi.fn((_l: string | null) => null);
      registerSubmissionIpc({ ipcMain: onSend.ipcMain as never, context: sendContextFn, reporter: { send: async () => ({ ok: true }) } });
      await onSend.handlers.get('loadkit:submission:send')!({}, draft, bogus);
      expect(sendContextFn.mock.calls).toEqual([[null]]);
    }
  });

  // WHAT THE PANEL SHOWED IS WHAT GETS STORED. The panel renders a "From this machine: ..." block
  // from the context this channel returns, and its whole claim is that the disclosure and the
  // payload are the same thing. `send` used to call context() a second time, so anything that
  // changed in between produced a row disagreeing with what was on screen when Send was pressed -
  // and `presentation` changes the moment the user switches between Game Mode and the desktop
  // window, which is a session-long panel away from being rare.
  describe('the context it discloses is the context it sends', () => {
    const draft = { kind: 'game-fix', body: 'x', gameName: null, gameSlug: null, links: [], contact: null };
    const ctx = (presentation: string) =>
      ({ appVersion: '0.1.37', platform: 'linux' as const, deviceClass: 'steam-machine', launcher: 'steam', presentation });

    it('sends the disclosed snapshot even after the machine would answer differently', async () => {
      const { handlers, ipcMain } = harness();
      const send = vi.fn(async (_draft: unknown, _context: unknown) => ({ ok: true as const }));
      // First call answers 'desktop' (what the panel shows), every later call 'big-picture'.
      const context = vi.fn().mockReturnValueOnce(ctx('desktop')).mockReturnValue(ctx('big-picture'));
      registerSubmissionIpc({ ipcMain: ipcMain as never, context: context as never, reporter: { send } });

      const disclosed = await handlers.get('loadkit:submission:context')!({}, 'steam');
      expect(disclosed).toMatchObject({ presentation: 'desktop' });

      await handlers.get('loadkit:submission:send')!({}, draft, 'steam');
      expect(send.mock.calls[0][1]).toEqual(disclosed);
      // The point: NOT the value a second resolution would have produced.
      expect(send.mock.calls[0][1]).toMatchObject({ presentation: 'desktop' });
    });

    it('is still MAIN\'s own value, never the renderer\'s: the draft cannot carry a context', async () => {
      const { handlers, ipcMain } = harness();
      const send = vi.fn(async (_draft: unknown, _context: unknown) => ({ ok: true as const }));
      registerSubmissionIpc({ ipcMain: ipcMain as never, context: () => ctx('desktop') as never, reporter: { send } });
      // A compromised renderer putting a context on the draft changes nothing: the second
      // argument is what the reporter stamps, and it comes from d.context().
      await handlers.get('loadkit:submission:send')!({}, { ...draft, context: { deviceClass: 'forged' } }, 'steam');
      expect(send.mock.calls[0][1]).toMatchObject({ deviceClass: 'steam-machine' });
    });

    it('resolves fresh when the send names a launcher nothing was disclosed for', async () => {
      const { handlers, ipcMain } = harness();
      const send = vi.fn(async (_draft: unknown, _context: unknown) => ({ ok: true as const }));
      const context = vi.fn((l: string | null) => ({ ...ctx('desktop'), launcher: l ?? 'unknown' }));
      registerSubmissionIpc({ ipcMain: ipcMain as never, context: context as never, reporter: { send } });

      await handlers.get('loadkit:submission:context')!({}, 'steam');
      await handlers.get('loadkit:submission:send')!({}, draft, 'epic');
      expect(context).toHaveBeenLastCalledWith('epic');
      expect(send.mock.calls[0][1]).toMatchObject({ launcher: 'epic' });
    });

    it('re-discloses when the panel is reopened, rather than serving a stale snapshot', async () => {
      const { handlers, ipcMain } = harness();
      const send = vi.fn(async (_draft: unknown, _context: unknown) => ({ ok: true as const }));
      const context = vi.fn().mockReturnValueOnce(ctx('desktop')).mockReturnValue(ctx('big-picture'));
      registerSubmissionIpc({ ipcMain: ipcMain as never, context: context as never, reporter: { send } });

      await handlers.get('loadkit:submission:context')!({}, 'steam');          // first panel
      const reopened = await handlers.get('loadkit:submission:context')!({}, 'steam'); // second panel
      expect(reopened).toMatchObject({ presentation: 'big-picture' });
      await handlers.get('loadkit:submission:send')!({}, draft, 'steam');
      expect(send.mock.calls[0][1]).toEqual(reopened);
    });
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
