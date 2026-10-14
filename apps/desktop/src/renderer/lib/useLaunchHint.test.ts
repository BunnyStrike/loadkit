import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useLaunchHint } from './useLaunchHint';

it('says Epic is busy instead of a generic failure when another Epic operation holds the lease', async () => {
  const { result } = renderHook(() => useLaunchHint());
  await act(async () => { result.current.run(async () => ({ ok: false, reason: 'busy' })); });
  expect(result.current.hint).toBe('Epic is busy installing another game. Try again when it finishes.');
  await act(async () => { result.current.run(async () => ({ ok: false, reason: 'open-failed' })); });
  expect(result.current.hint).toBe("Couldn't launch");
});

it('shows the fixed reason a failed launch carries (a Proton build that could not be prepared)', async () => {
  const { result } = renderHook(() => useLaunchHint());
  await act(async () => { result.current.run(async () => ({ ok: false, reason: 'open-failed', notice: "Couldn't prepare X. Check your connection and try again, or pick another Proton build in Launch settings." })); });
  expect(result.current.hint).toBe("Couldn't prepare X. Check your connection and try again, or pick another Proton build in Launch settings.");
});

it('shows the notice of a launch that went ahead, and an announcement only while a launch is in flight', async () => {
  const { result } = renderHook(() => useLaunchHint());
  let finish: (v: { ok: boolean; notice?: string }) => void = () => {};
  await act(async () => { result.current.run(() => new Promise(resolve => { finish = resolve; })); });
  await act(async () => { result.current.announce('Switching to X — the first time downloads about 450 MB.'); });
  expect(result.current.hint).toBe('Switching to X — the first time downloads about 450 MB.');
  await act(async () => { finish({ ok: true, notice: "X isn't available; using Y." }); });
  expect(result.current.hint).toBe("X isn't available; using Y.");
  // Too late: the launch already finished.
  await act(async () => { result.current.announce('stale'); });
  expect(result.current.hint).toBe("X isn't available; using Y.");
});
