// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { ManagedGameInstall } from '../../shared/game-install';
import { createOwnerUpdates } from './owner-updates';

const job = (id: string, state = 'downloading') => ({ id, state }) as ManagedGameInstall;
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
function setup() {
  let token: string | null = 't-ann';
  const getOwner = vi.fn(async (value: string): Promise<string | null> => value.slice(2));
  const send = vi.fn();
  return { update: createOwnerUpdates({ getToken: () => token, getOwner, send }), getOwner, send, setToken: (value: string | null) => { token = value; } };
}

it('sends a job only while its own user is signed in', async () => {
  const s = setup();
  s.update('gog', job('1'), 'ann'); s.update('gog', job('2'), 'bob'); await settle();
  expect(s.send.mock.calls).toEqual([['gog', job('1')]]);
  s.setToken('t-bob'); s.update('gog', job('1'), 'ann'); await settle();
  s.setToken(null); s.update('gog', job('1'), 'ann'); await settle();
  expect(s.send).toHaveBeenCalledTimes(1);
});
it('drops an update when the user changes during the lookup', async () => {
  const s = setup();
  s.getOwner.mockImplementationOnce(async () => { s.setToken('t-bob'); return 'ann'; });
  s.update('gog', job('1'), 'ann'); await settle();
  expect(s.send).not.toHaveBeenCalled();
});
it('keeps only the latest state of a job during a slow lookup, and survives a failed lookup or send', async () => {
  const s = setup();
  s.getOwner.mockRejectedValueOnce(new Error('offline'));
  s.update('gog', job('1'), 'ann'); await settle();
  let answer!: (owner: string) => void;
  s.getOwner.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  s.send.mockImplementationOnce(() => { throw new Error('window closed'); });
  s.update('gog', job('1'), 'ann'); await Promise.resolve();
  s.update('gog', job('1', 'ready'), 'ann'); s.update('epic', job('3'), 'ann');
  answer('ann'); await settle();
  expect(s.send.mock.calls).toEqual([['gog', job('1', 'ready')], ['epic', job('3')]]);
});
