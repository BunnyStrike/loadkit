import { describe, expect, it } from 'vitest';
import type { InstallJob } from '../game-install/journal';
import { pickInstallJob } from './find-job';

const job = (id: string, over: Record<string, unknown> = {}, identity: Record<string, unknown> = {}) => ({
  id, state: 'ready', identity: { store: 'gog', gameId: '1', loadkitUserId: 'u', installDir: '/a', ...identity }, ...over }) as unknown as InstallJob;
const want = { store: 'gog' as const, owner: 'u', gameId: '1' };

describe('pickInstallJob', () => {
  it('matches owner, store and game; ignores canceled jobs', () => {
    const jobs = [job('x', { state: 'canceled' }), job('y', {}, { loadkitUserId: 'other' }), job('z', {}, { store: 'epic' }), job('ok')];
    expect(pickInstallJob(jobs, want)?.id).toBe('ok');
  });
  it('prefers a ready job, else the first match', () => {
    expect(pickInstallJob([job('a', { state: 'failed' }), job('b')], want)?.id).toBe('b');
    expect(pickInstallJob([job('a', { state: 'failed' }), job('c', { state: 'downloading' })], want)?.id).toBe('a');
  });
  it('picks the installation in the named folder when a game has two', () => {
    const jobs = [job('a', {}, { installDir: '/a' }), job('b', {}, { installDir: '/b' })];
    expect(pickInstallJob(jobs, { ...want, installDir: '/b' })?.id).toBe('b');
    expect(pickInstallJob(jobs, { ...want, installDir: '/nope' })).toBeUndefined();
    expect(pickInstallJob(jobs, want)?.id).toBe('a');
  });
});
