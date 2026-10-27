import { describe, it, expect, vi } from 'vitest';
import { createGamepadIntentForwarder } from './intent-forwarder';
import type { NavIntent } from '../../shared/types';

describe('createGamepadIntentForwarder', () => {
  it('forwards every intent to the renderer unconditionally, regardless of throttling', () => {
    const sendToRenderer = vi.fn();
    const rewriteSnapshot = vi.fn();
    const forward = createGamepadIntentForwarder({ sendToRenderer, rewriteSnapshot, now: () => 0 });
    for (let i = 0; i < 50; i++) forward('down' as NavIntent);
    expect(sendToRenderer).toHaveBeenCalledTimes(50);
  });

  it('drops intents while the controller belongs to a game in front of Loadkit, and resumes after', () => {
    const sendToRenderer = vi.fn();
    let suspended = true;
    const forward = createGamepadIntentForwarder({ sendToRenderer, rewriteSnapshot: vi.fn(), now: () => 0, suspended: () => suspended });
    forward('confirm' as NavIntent);
    expect(sendToRenderer).not.toHaveBeenCalled();
    suspended = false;
    forward('confirm' as NavIntent);
    expect(sendToRenderer).toHaveBeenCalledWith('confirm');
  });

  it('a burst of 50 intents at the same instant triggers exactly ONE snapshot rewrite', () => {
    const rewriteSnapshot = vi.fn();
    const forward = createGamepadIntentForwarder({
      sendToRenderer: vi.fn(),
      rewriteSnapshot,
      now: () => 0,
    });
    for (let i = 0; i < 50; i++) forward('down' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(1);
  });

  it('a second burst after the throttle window elapses triggers a second rewrite', () => {
    let now = 0;
    const rewriteSnapshot = vi.fn();
    const forward = createGamepadIntentForwarder({
      sendToRenderer: vi.fn(),
      rewriteSnapshot,
      now: () => now,
      throttleMs: 2000,
    });
    for (let i = 0; i < 50; i++) forward('down' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(1);

    now = 1999;
    forward('down' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(1); // still inside the 2s window

    now = 2000;
    forward('down' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(2);
  });

  it('respects a custom throttleMs', () => {
    let now = 0;
    const rewriteSnapshot = vi.fn();
    const forward = createGamepadIntentForwarder({
      sendToRenderer: vi.fn(),
      rewriteSnapshot,
      now: () => now,
      throttleMs: 500,
    });
    forward('confirm' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(1);
    now = 499;
    forward('confirm' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(1);
    now = 500;
    forward('confirm' as NavIntent);
    expect(rewriteSnapshot).toHaveBeenCalledTimes(2);
  });

  it('works with real vitest fake timers, defaulting to Date.now and a 2s throttle', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const rewriteSnapshot = vi.fn();
      const forward = createGamepadIntentForwarder({ sendToRenderer: vi.fn(), rewriteSnapshot });

      // Burst of 50 intents "at launch" — one rewrite only.
      for (let i = 0; i < 50; i++) forward('down' as NavIntent);
      expect(rewriteSnapshot).toHaveBeenCalledTimes(1);

      // Still inside the 2s window.
      vi.advanceTimersByTime(1999);
      forward('down' as NavIntent);
      expect(rewriteSnapshot).toHaveBeenCalledTimes(1);

      // Past the 2s window — a second rewrite.
      vi.advanceTimersByTime(1);
      forward('down' as NavIntent);
      expect(rewriteSnapshot).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
