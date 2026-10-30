import { describe, it, expect, vi } from 'vitest';
import { routeEvdevIntents } from './evdev-route';

describe('routeEvdevIntents', () => {
  it('forwards a press once with its source nodes sorted and comma-joined, and reports nothing (the renderer owns acted)', async () => {
    const emit = vi.fn();
    const forward = vi.fn();
    const route = routeEvdevIntents({ gate: { suspended: async () => false }, forward, emit });
    route('confirm', ['/dev/input/event7', '/dev/input/event12']);
    await vi.waitFor(() => expect(forward).toHaveBeenCalledTimes(1));
    expect(forward).toHaveBeenCalledWith('confirm', '/dev/input/event12,/dev/input/event7');
    expect(emit).not.toHaveBeenCalled();
  });

  it('reports a held press with its node and does not forward it', async () => {
    const emit = vi.fn();
    const forward = vi.fn();
    const route = routeEvdevIntents({ gate: { suspended: async () => true }, forward, emit });
    route('down', ['/dev/input/event3']);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
    expect(emit).toHaveBeenCalledWith({ t: 'press', path: 'evdev', intent: 'down', fate: 'held', node: '/dev/input/event3' });
    expect(forward).not.toHaveBeenCalled();
  });

  it('omits node when no source is known', async () => {
    const emit = vi.fn();
    const forward = vi.fn();
    const route = routeEvdevIntents({ gate: { suspended: async () => false }, forward, emit });
    route('up', []);
    await vi.waitFor(() => expect(forward).toHaveBeenCalledTimes(1));
    expect(forward).toHaveBeenCalledWith('up', undefined);
    const held = routeEvdevIntents({ gate: { suspended: async () => true }, forward, emit });
    held('up', []);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
    expect(emit.mock.calls[0]?.[0]).not.toHaveProperty('node');
  });
});
