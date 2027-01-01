import { describe, expect, it, vi } from 'vitest';
import { createIntentRelay } from './intent-relay';

describe('createIntentRelay', () => {
  it('reports a press that arrives before anyone listens, and does not replay it later (LOAD-155)', () => {
    const dropped = vi.fn();
    const relay = createIntentRelay(dropped);
    relay.receive('down', '/dev/input/event14');
    expect(dropped).toHaveBeenCalledWith('down', '/dev/input/event14');
    const listener = vi.fn();
    relay.subscribe(listener);
    expect(listener).not.toHaveBeenCalled();
  });
  it('delivers to every listener once one is there, and reports nothing', () => {
    const dropped = vi.fn();
    const relay = createIntentRelay(dropped);
    const a = vi.fn(), b = vi.fn();
    relay.subscribe(a);
    relay.subscribe(b);
    relay.receive('confirm');
    expect(a).toHaveBeenCalledWith('confirm', undefined);
    expect(b).toHaveBeenCalledWith('confirm', undefined);
    expect(dropped).not.toHaveBeenCalled();
  });
  it('announces the first listener once, after it is in place', () => {
    const got = vi.fn();
    const relay = createIntentRelay(vi.fn(), () => relay.receive('down'));
    relay.subscribe(got);
    relay.subscribe(vi.fn());
    expect(got).toHaveBeenCalledOnce();
  });
  it('reports again once the last listener has gone', () => {
    const dropped = vi.fn();
    const relay = createIntentRelay(dropped);
    const off = relay.subscribe(vi.fn());
    off();
    relay.receive('up');
    expect(dropped).toHaveBeenCalledWith('up', undefined);
  });
});
