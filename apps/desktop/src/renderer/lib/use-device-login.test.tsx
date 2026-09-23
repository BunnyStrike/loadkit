import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDeviceLogin } from './use-device-login';
import type { DeviceLoginPoll, DeviceLoginStart } from '@shared/types';

const code = (n = 1): DeviceLoginStart => ({
  userCode: `CODE000${n}`, verificationUriComplete: `https://x/device?user_code=CODE000${n}`,
  expiresAt: new Date(Date.now() + 600_000).toISOString(), interval: 5,
});

function stub(polls: DeviceLoginPoll[], starts: (DeviceLoginStart | null)[] = [code(1), code(2), code(3)]) {
  const api = {
    startDeviceLogin: vi.fn(async () => starts.shift() ?? null),
    pollDeviceLogin: vi.fn(async () => polls.shift() ?? { status: 'pending', interval: 5 } as DeviceLoginPoll),
    cancelDeviceLogin: vi.fn(async () => {}),
  };
  (window as unknown as { loadkit: unknown }).loadkit = api;
  return api;
}

const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('useDeviceLogin', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts a code and exposes the QR url', async () => {
    stub([]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(0);
    expect(result.current.state).toEqual({ phase: 'ready', userCode: 'CODE0001', url: 'https://x/device?user_code=CODE0001' });
  });

  it('polls on the interval and reports approval once', async () => {
    const api = stub([{ status: 'pending', interval: 5 }, { status: 'approved', session: { userId: 'u1', email: 'a@b.com' } }]);
    const onApproved = vi.fn();
    const { result } = renderHook(() => useDeviceLogin(onApproved));
    await tick(0);
    await tick(4_999);
    expect(api.pollDeviceLogin).not.toHaveBeenCalled();
    await tick(1);
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1);
    await tick(5_000);
    expect(onApproved).toHaveBeenCalledWith({ userId: 'u1', email: 'a@b.com' });
    expect(result.current.state.phase).toBe('approved');
    await tick(20_000);
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(2);
  });

  it('honours a slowed-down interval', async () => {
    const api = stub([{ status: 'pending', interval: 10 }]);
    renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000);
    await tick(9_999);
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(2);
  });

  it('gets a new code when the old one expires', async () => {
    const api = stub([{ status: 'expired' }]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000);
    await tick(0);
    expect(api.startDeviceLogin).toHaveBeenCalledTimes(2);
    expect(result.current.state).toMatchObject({ phase: 'ready', userCode: 'CODE0002' });
  });

  it('shows denied, then gets a new code', async () => {
    stub([{ status: 'denied' }]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000);
    expect(result.current.state.phase).toBe('denied');
    await tick(3_000);
    expect(result.current.state).toMatchObject({ phase: 'ready', userCode: 'CODE0002' });
  });

  it('goes unavailable when a code cannot be started, and retry recovers', async () => {
    stub([], [null, code(2)]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(0);
    expect(result.current.state.phase).toBe('unavailable');
    act(() => result.current.retry());
    await tick(0);
    expect(result.current.state).toMatchObject({ phase: 'ready', userCode: 'CODE0002' });
  });

  it('tolerates two poll errors but goes unavailable on the third', async () => {
    stub([{ status: 'error' }, { status: 'error' }, { status: 'error' }]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000); await tick(5_000);
    expect(result.current.state.phase).toBe('ready');
    await tick(5_000);
    expect(result.current.state.phase).toBe('unavailable');
  });

  it('stops polling and cancels on unmount', async () => {
    const api = stub([]);
    const { unmount } = renderHook(() => useDeviceLogin(() => {}));
    await tick(0);
    unmount();
    await tick(30_000);
    expect(api.pollDeviceLogin).not.toHaveBeenCalled();
    expect(api.cancelDeviceLogin).toHaveBeenCalled();
  });

  it('goes unavailable (not stuck loading) when startDeviceLogin rejects', async () => {
    const api = {
      startDeviceLogin: vi.fn().mockRejectedValue(new Error('ipc down')),
      pollDeviceLogin: vi.fn(),
      cancelDeviceLogin: vi.fn(async () => {}),
    };
    (window as unknown as { loadkit: unknown }).loadkit = api;
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(0);
    expect(result.current.state.phase).toBe('unavailable');
    expect(api.pollDeviceLogin).not.toHaveBeenCalled();
  });

  it('treats a rejected pollDeviceLogin as an error (3-strikes, then unavailable)', async () => {
    const api = {
      startDeviceLogin: vi.fn().mockResolvedValueOnce(code(1)),
      pollDeviceLogin: vi.fn().mockRejectedValue(new Error('ipc down')),
      cancelDeviceLogin: vi.fn(async () => {}),
    };
    (window as unknown as { loadkit: unknown }).loadkit = api;
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000); await tick(5_000);
    expect(result.current.state.phase).toBe('ready');
    await tick(5_000);
    expect(result.current.state.phase).toBe('unavailable');
  });

  it('treats an unconfirmed poll as terminal: phase approved, onApproved not called, no further polls', async () => {
    const api = stub([{ status: 'unconfirmed' } as unknown as DeviceLoginPoll]);
    const onApproved = vi.fn();
    const { result } = renderHook(() => useDeviceLogin(onApproved));
    await tick(5_000);
    expect(result.current.state.phase).toBe('approved');
    expect(onApproved).not.toHaveBeenCalled();
    await tick(30_000);
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1);
  });

  it('treats an unrecognized poll status as an error rather than getting stuck', async () => {
    stub([{ status: 'bogus' } as unknown as DeviceLoginPoll, { status: 'bogus' } as unknown as DeviceLoginPoll, { status: 'bogus' } as unknown as DeviceLoginPoll]);
    const { result } = renderHook(() => useDeviceLogin(() => {}));
    await tick(5_000); await tick(5_000);
    expect(result.current.state.phase).toBe('ready');
    await tick(5_000);
    expect(result.current.state.phase).toBe('unavailable');
  });
});
