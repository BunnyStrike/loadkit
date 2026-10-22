import { describe, expect, it, vi } from 'vitest';
import { subscribeWithCurrent } from './subscribe-current';

function bus() {
  let listener: ((v: number) => void) | undefined;
  return { subscribe: (l: (v: number) => void) => { listener = l; return () => { listener = undefined; }; }, push: (v: number) => listener?.(v), has: () => !!listener };
}

describe('subscribeWithCurrent', () => {
  it('delivers the current value to a late subscriber', async () => {
    const b = bus(), cb = vi.fn();
    subscribeWithCurrent(async () => 7, b.subscribe, cb);
    await Promise.resolve(); await Promise.resolve();
    expect(cb).toHaveBeenCalledWith(7);
  });
  it('lets a push that beat the fetch win', async () => {
    const b = bus(), cb = vi.fn();
    let resolve!: (v: number) => void;
    subscribeWithCurrent(() => new Promise<number>(r => { resolve = r; }), b.subscribe, cb);
    b.push(2); resolve(1);
    await Promise.resolve(); await Promise.resolve();
    expect(cb.mock.calls).toEqual([[2]]);
  });
  it('stops after unsubscribe, even for an in-flight fetch', async () => {
    const b = bus(), cb = vi.fn();
    const off = subscribeWithCurrent(async () => 1, b.subscribe, cb);
    off();
    await Promise.resolve(); await Promise.resolve();
    expect(cb).not.toHaveBeenCalled();
    expect(b.has()).toBe(false);
  });
});
