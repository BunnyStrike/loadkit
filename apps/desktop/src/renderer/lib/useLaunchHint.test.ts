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
