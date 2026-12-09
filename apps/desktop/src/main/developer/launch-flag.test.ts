import { describe, it, expect, vi } from 'vitest';
import { devModeRequested, applyDevModeFlag } from './launch-flag';

describe('launch flag', () => {
  it('is requested by --dev-mode or LOADKIT_DEV_MODE=1 only', () => {
    expect(devModeRequested(['loadkit', '--dev-mode'], {})).toBe(true);
    expect(devModeRequested(['loadkit'], { LOADKIT_DEV_MODE: '1' })).toBe(true);
    expect(devModeRequested(['loadkit'], { LOADKIT_DEV_MODE: 'true' })).toBe(false);
    expect(devModeRequested(['loadkit', '--dev-mode=1'], {})).toBe(false);
  });

  it('turns developer mode on once, with history, and never a tool', () => {
    let file = { unlocked: false };
    const store = {
      read: vi.fn(() => file as never),
      write: vi.fn((p: { unlocked: boolean }) => { file = { ...file, ...p }; }),
      appendHistory: vi.fn(),
    };
    expect(applyDevModeFlag(store, () => 5)).toBe(true);
    expect(store.write).toHaveBeenCalledWith({ unlocked: true });
    expect(store.appendHistory).toHaveBeenCalledWith({ at: 5, event: 'mode-on', detail: 'launch flag' });
    expect(applyDevModeFlag(store, () => 6)).toBe(false);
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it('never throws', () => {
    const store = { read: () => { throw new Error('EIO'); }, write: vi.fn(), appendHistory: vi.fn() };
    expect(applyDevModeFlag(store as never, () => 1)).toBe(false);
  });
});
