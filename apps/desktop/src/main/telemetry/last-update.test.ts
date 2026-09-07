import { describe, expect, it } from 'vitest';
import { lastUpdatePath, readLastUpdate, writeLastUpdate, type LastUpdate } from './last-update';

const entry: LastUpdate = { from: '0.1.23', to: '0.1.24', result: 'ok', at: '2026-09-06T12:00:00.000Z' };

describe('last-update', () => {
  it('round-trips', () => {
    let txt = '';
    writeLastUpdate((_p, s) => { txt = s; }, 'p', entry);
    expect(readLastUpdate(() => txt, 'p')).toEqual(entry);
  });
  it('accepts a failed entry with to: null', () => {
    const failed: LastUpdate = { ...entry, to: null, result: 'failed' };
    let txt = '';
    writeLastUpdate((_p, s) => { txt = s; }, 'p', failed);
    expect(readLastUpdate(() => txt, 'p')).toEqual(failed);
  });
  it('missing, corrupt, wrong-shaped or throwing reads are null; a write error is swallowed', () => {
    expect(readLastUpdate(() => null, 'p')).toBeNull();
    expect(readLastUpdate(() => '{', 'p')).toBeNull();
    expect(readLastUpdate(() => JSON.stringify({ from: 1, to: 2, result: 'ok', at: 'x' }), 'p')).toBeNull();
    expect(readLastUpdate(() => JSON.stringify({ ...entry, result: 'maybe' }), 'p')).toBeNull();
    expect(readLastUpdate(() => { throw new Error('EACCES'); }, 'p')).toBeNull();
    expect(() => writeLastUpdate(() => { throw new Error('ENOSPC'); }, 'p', entry)).not.toThrow();
  });
  it('path', () => expect(lastUpdatePath('/u')).toBe('/u/loadkit/last-update.json'));
});
