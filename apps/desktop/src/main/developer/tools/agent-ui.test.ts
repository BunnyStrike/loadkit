import { describe, it, expect, vi } from 'vitest';
import { cleanState, pressScript, createAgentUi, STATE_SCRIPT, agentMayPress } from './agent-ui';

describe('agent UI', () => {
  it('pressScript refuses ids that could break out of the selector', () => {
    expect(() => pressScript('a"]')).toThrow();
    expect(() => pressScript("a'); x('")).toThrow();
    const s = pressScript('library-tile-1');
    expect(s).toContain('[data-testid=');
    expect(s).toContain('"\\"library-tile-1\\""');
  });

  it('pressScript clicks only what a person could reach', () => {
    document.body.innerHTML = '<button data-testid="go">Go</button><button data-testid="off" disabled>Off</button>'
      + '<div data-agent-off-limits><button data-testid="secret">S</button></div><button data-testid="under">U</button>';
    const rect = { left: 10, top: 10, width: 20, height: 20 } as DOMRect;
    for (const b of Array.from(document.querySelectorAll('button'))) b.getBoundingClientRect = () => rect;
    const go = document.querySelector('[data-testid="go"]')!;
    const covered = document.querySelector('[data-testid="under"]')!;
    let topEl: Element = go;
    document.elementFromPoint = () => topEl;
    const onClick = vi.fn();
    go.addEventListener('click', onClick);
    // eslint-disable-next-line no-eval
    const run = (id: string) => (0, eval)(pressScript(id));
    expect(run('go')).toBe(true);
    expect(run('missing')).toBe(false);
    expect(run('off')).toBe(false);
    expect(run('secret')).toBe(false);
    topEl = go;
    expect(covered && run('under')).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('never presses developer controls', () => {
    expect(agentMayPress('developer-tool-agent')).toBe(false);
    expect(agentMayPress('developer-mode-confirm-on')).toBe(false);
    expect(agentMayPress('settings-nav-developer')).toBe(false);
    expect(agentMayPress('library-tile-1')).toBe(true);
    expect(() => pressScript('developer-badge')).toThrow();
  });

  it('STATE_SCRIPT reads the route and focused element', () => {
    document.documentElement.dataset.loadkitRoute = 'settings';
    document.body.innerHTML = '<div class="is-focused" data-testid="t">Hello</div>';
    // eslint-disable-next-line no-eval
    const s = cleanState((0, eval)(STATE_SCRIPT));
    expect(s?.route).toBe('settings');
    expect(s?.focused?.testId).toBe('t');
  });

  it('cleanState keeps only the promised fields and types', () => {
    expect(cleanState(null)).toBeNull();
    expect(cleanState({ route: 3, focused: { testId: 7, text: 'x', extra: 1 }, title: 'T', text: 'body', evil: () => 1 }))
      .toEqual({ route: null, focused: { text: 'x' }, title: 'T', text: 'body' });
  });

  it('does nothing with no live window', async () => {
    const ui = createAgentUi(() => null);
    expect(await ui.state()).toBeNull();
    expect(await ui.input('confirm')).toBe('no-window');
    expect(ui.navigate('library')).toBe(false);
    expect(await ui.press('x')).toBe('no-window');
    expect(await ui.screenshot()).toBeNull();
  });

  it('sends intents on the controller channel and routes on the agent channel', async () => {
    const send = vi.fn();
    const ui = createAgentUi(() => ({ isDestroyed: () => false, send, executeJavaScript: vi.fn(), capturePage: vi.fn() }));
    expect(await ui.input('back')).toBe('ok');
    ui.navigate('downloads');
    expect(send.mock.calls).toEqual([['loadkit:gamepadIntent', 'back'], ['loadkit:agent:navigate', 'downloads']]);
  });

  it('holds input and presses while a game has the controller', async () => {
    const send = vi.fn();
    const executeJavaScript = vi.fn(async () => true);
    const ui = createAgentUi(() => ({ isDestroyed: () => false, send, executeJavaScript, capturePage: vi.fn() }), async () => true);
    expect(await ui.input('confirm')).toBe('held');
    expect(await ui.press('go')).toBe('held');
    expect(send).not.toHaveBeenCalled();
    expect(executeJavaScript).not.toHaveBeenCalled();
  });
});
