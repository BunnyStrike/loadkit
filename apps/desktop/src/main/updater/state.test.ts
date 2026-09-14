import { describe, it, expect } from 'vitest';
import { nextStatus, justUpdatedVersion } from './state';
import type { UpdateStatus } from '../../shared/types';

const idle: UpdateStatus = { kind: 'idle' };

describe('nextStatus', () => {
  it('starts downloading when an update is available', () => {
    expect(nextStatus(idle, { type: 'available', version: '0.2.0' }))
      .toEqual({ kind: 'downloading', version: '0.2.0' });
  });

  it('records download progress while downloading, clamped and rounded', () => {
    expect(nextStatus({ kind: 'downloading', version: '0.3.0' }, { type: 'progress', version: '0.3.0', percent: 42.6 }))
      .toEqual({ kind: 'downloading', version: '0.3.0', progress: 43 });
    expect(nextStatus({ kind: 'downloading', version: '0.3.0' }, { type: 'progress', version: '0.3.0', percent: 140 }))
      .toEqual({ kind: 'downloading', version: '0.3.0', progress: 100 });
  });

  it('ignores a progress tick that arrives when not downloading (never drags status backwards)', () => {
    const ready = { kind: 'ready', version: '0.3.0' } as const;
    expect(nextStatus(ready, { type: 'progress', version: '0.3.0', percent: 50 })).toBe(ready);
    const idle = { kind: 'idle' } as const;
    expect(nextStatus(idle, { type: 'progress', version: '0.3.0', percent: 50 })).toBe(idle);
  });

  it('becomes ready once the download finishes', () => {
    const downloading: UpdateStatus = { kind: 'downloading', version: '0.2.0' };
    expect(nextStatus(downloading, { type: 'downloaded', version: '0.2.0' }))
      .toEqual({ kind: 'ready', version: '0.2.0' });
  });

  it('reports a manual-only update without downloading it', () => {
    expect(nextStatus(idle, { type: 'manual-only', version: '0.2.0' }))
      .toEqual({ kind: 'available-manual', version: '0.2.0' });
  });

  // The launch after an update starts in `just-updated`, and the startup check finishes
  // moments later reporting nothing new. Those are two independent facts about the same
  // session - the second must not erase the first, or the user never sees they updated.
  it('keeps the just-updated note when the check finds nothing', () => {
    const justUpdated: UpdateStatus = { kind: 'just-updated', version: '0.2.0' };
    expect(nextStatus(justUpdated, { type: 'not-available' })).toEqual(justUpdated);
  });

  it('keeps the just-updated note when the check errors', () => {
    const justUpdated: UpdateStatus = { kind: 'just-updated', version: '0.2.0' };
    expect(nextStatus(justUpdated, { type: 'error' })).toEqual(justUpdated);
  });

  it('falls back to idle on error from any other state', () => {
    const downloading: UpdateStatus = { kind: 'downloading', version: '0.2.0' };
    expect(nextStatus(downloading, { type: 'error' })).toEqual(idle);
  });

  it('falls back to idle when no update is available', () => {
    expect(nextStatus(idle, { type: 'not-available' })).toEqual(idle);
  });
});

describe('justUpdatedVersion', () => {
  it('announces a version bump', () => {
    expect(justUpdatedVersion('0.1.0', '0.2.0')).toBe('0.2.0');
  });

  it('says nothing when the version is unchanged', () => {
    expect(justUpdatedVersion('0.2.0', '0.2.0')).toBeNull();
  });

  // A fresh install has no stored version. Announcing "Updated to 0.1.0" to someone who
  // just installed 0.1.0 is a lie, and it is the very first thing they would see.
  it('says nothing on a first-ever launch', () => {
    expect(justUpdatedVersion(null, '0.1.0')).toBeNull();
  });

  it('says nothing on a downgrade', () => {
    expect(justUpdatedVersion('0.3.0', '0.2.0')).toBeNull();
  });

  it('compares numerically, not lexically', () => {
    expect(justUpdatedVersion('0.9.0', '0.10.0')).toBe('0.10.0');
  });
});
