import { describe, it, expect, vi } from 'vitest';
import { InputBridge } from './InputBridge';
import { pushTabHandler, dispatchTab } from './tabHandlers';

describe('tab handler stack', () => {
  it('the most recent handler wins and removing it restores the previous one', () => {
    const base = vi.fn(); const screen = vi.fn();
    const offBase = pushTabHandler(base);
    const offScreen = pushTabHandler(screen);
    dispatchTab(1);
    expect(screen).toHaveBeenCalledWith(1);
    expect(base).not.toHaveBeenCalled();
    offScreen();
    dispatchTab(-1);
    expect(base).toHaveBeenCalledWith(-1);
    offBase();
  });

  it('a base handler stays at the bottom even when it is registered after a screen handler', () => {
    const base = vi.fn(); const screen = vi.fn();
    const offScreen = pushTabHandler(screen);
    const offBase = pushTabHandler(base, { base: true });
    dispatchTab(1);
    expect(screen).toHaveBeenCalledOnce();
    expect(base).not.toHaveBeenCalled();
    offScreen();
    dispatchTab(1);
    expect(base).toHaveBeenCalledOnce();
    offBase();
  });

  it('removing a handler twice, or out of order, only removes that handler', () => {
    const a = vi.fn(); const b = vi.fn();
    const offA = pushTabHandler(a);
    const offB = pushTabHandler(b);
    offA(); offA();
    dispatchTab(1);
    expect(b).toHaveBeenCalledOnce();
    expect(a).not.toHaveBeenCalled();
    offB();
  });

  it('InputBridge routes bumper intents through the stack and restores on dispose', () => {
    const base = vi.fn(); const screen = vi.fn();
    const bridge = new InputBridge(new EventTarget());
    bridge.onTab(base, { base: true });
    const off = pushTabHandler(screen);
    bridge.handleIntent('tabNext');
    expect(screen).toHaveBeenCalledWith(1);
    off();
    bridge.handleIntent('tabPrev');
    expect(base).toHaveBeenCalledWith(-1);
    bridge.dispose();
    bridge.handleIntent('tabNext');
    expect(base).toHaveBeenCalledOnce();
  });
});
