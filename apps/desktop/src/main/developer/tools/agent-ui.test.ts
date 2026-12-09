import { describe, it, expect, vi } from 'vitest';
import { cleanState, pressScript, createAgentUi, STATE_SCRIPT } from './agent-ui';

describe('agent UI', () => {
  it('pressScript refuses ids that could break out of the selector', () => {
    expect(() => pressScript('a"]')).toThrow();
    expect(() => pressScript("a'); x('")).toThrow();
    const s = pressScript('developer-tool-logs');
    expect(s).toContain('[data-testid=');
    expect(s).toContain('"\\"developer-tool-logs\\""');
  });

  it('pressScript finds and clicks in a real DOM', () => {
    document.body.innerHTML = '<button data-testid="go">Go</button>';
    const onClick = vi.fn();
    document.querySelector('button')!.addEventListener('click', onClick);
    // eslint-disable-next-line no-eval
    expect((0, eval)(pressScript('go'))).toBe(true);
    // eslint-disable-next-line no-eval
    expect((0, eval)(pressScript('missing'))).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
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
    expect(ui.input('confirm')).toBe(false);
    expect(ui.navigate('library')).toBe(false);
    expect(await ui.press('x')).toBe(false);
    expect(await ui.screenshot()).toBeNull();
  });

  it('sends intents on the controller channel and routes on the agent channel', () => {
    const send = vi.fn();
    const ui = createAgentUi(() => ({ isDestroyed: () => false, send, executeJavaScript: vi.fn(), capturePage: vi.fn() }));
    ui.input('back');
    ui.navigate('downloads');
    expect(send.mock.calls).toEqual([['loadkit:gamepadIntent', 'back'], ['loadkit:agent:navigate', 'downloads']]);
  });
});
