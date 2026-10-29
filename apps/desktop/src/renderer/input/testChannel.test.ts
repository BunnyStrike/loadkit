import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoadkitApi } from '@shared/types';
import { rendererTestChannel } from './testChannel';

const flush = () => new Promise((r) => setTimeout(r, 0));
const apiWith = (testChannel: LoadkitApi['testChannel']) => ({ testChannel }) as unknown as LoadkitApi;

afterEach(() => { vi.restoreAllMocks(); });

describe('rendererTestChannel isOff', () => {
  it('is true with no api, false while main\'s answer is pending, true after it says no, false after it says yes', async () => {
    expect(rendererTestChannel(undefined).isOff?.()).toBe(true);
    const no = rendererTestChannel(apiWith({ enabled: async () => false, emit: vi.fn() }));
    expect(no.isOff?.()).toBe(false);
    await flush();
    expect(no.isOff?.()).toBe(true);
    const yes = rendererTestChannel(apiWith({ enabled: async () => true, emit: vi.fn() }));
    await flush();
    expect(yes.isOff?.()).toBe(false);
    expect(yes.isOn?.()).toBe(true);
  });
});

describe('rendererTestChannel', () => {
  it('is a no-op when the api is absent', async () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    for (const api of [undefined, apiWith(undefined)]) {
      const channel = rendererTestChannel(api);
      channel.emit({ t: 'nav', route: 'home', focus: null, ring: false });
      channel.afterNextFrame();
    }
    await flush();
    expect(raf).not.toHaveBeenCalled();
  });

  it('is a no-op when enabled() resolves false', async () => {
    const emit = vi.fn();
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    const channel = rendererTestChannel(apiWith({ enabled: async () => false, emit }));
    channel.emit({ t: 'press', path: 'chromium', intent: 'down', fate: 'acted' });
    channel.afterNextFrame();
    await flush();
    expect(emit).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
  });

  it('asks enabled() once and forwards events in order when enabled', async () => {
    const emit = vi.fn();
    const enabled = vi.fn(async () => true);
    const channel = rendererTestChannel(apiWith({ enabled, emit }));
    channel.emit({ t: 'press', path: 'chromium', intent: 'down', fate: 'acted' });
    channel.emit({ t: 'nav', route: 'home', focus: 'tile-1', ring: true });
    await flush();
    channel.emit({ t: 'press', path: 'chromium', intent: 'up', fate: 'held' });
    expect(emit.mock.calls.map(([e]) => (e as { t: string; intent?: string }).intent ?? (e as { t: string }).t)).toEqual(['down', 'nav']);
    await flush();
    expect(emit).toHaveBeenCalledTimes(3);
    expect(enabled).toHaveBeenCalledTimes(1);
  });

  it('isOn is false until enabled() says true, and stays false when it says false or the api is absent', async () => {
    const on = rendererTestChannel(apiWith({ enabled: async () => true, emit: vi.fn() }));
    expect(on.isOn?.()).toBe(false);
    await flush();
    expect(on.isOn?.()).toBe(true);
    const off = rendererTestChannel(apiWith({ enabled: async () => false, emit: vi.fn() }));
    const none = rendererTestChannel(undefined);
    await flush();
    expect([off.isOn?.(), none.isOn?.()]).toEqual([false, false]);
  });

  it('afterNextFrame emits frame after two animation frames', async () => {
    const emit = vi.fn();
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => callbacks.push(cb));
    vi.spyOn(performance, 'now').mockReturnValue(1234.5);
    const channel = rendererTestChannel(apiWith({ enabled: async () => true, emit }));
    channel.afterNextFrame();
    await flush();
    expect(callbacks).toHaveLength(1);
    expect(emit).not.toHaveBeenCalled();
    callbacks[0]!(0);
    expect(callbacks).toHaveLength(2);
    expect(emit).not.toHaveBeenCalled();
    callbacks[1]!(0);
    expect(emit).toHaveBeenCalledWith({ t: 'frame', rendererAt: 1234.5 });
  });
});
