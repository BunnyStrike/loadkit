// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLaunchLock } from './launch-lock';
import { TEST_CHANNEL_FLAG, TEST_CHANNEL_NO_LAUNCH_FLAG, type TestChannelEvent } from '../../shared/test-channel';

let dir: string;
let flagPath: string;
let lockPath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loadkit-ll-'));
  flagPath = join(dir, TEST_CHANNEL_FLAG);
  lockPath = join(dir, TEST_CHANNEL_NO_LAUNCH_FLAG);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function lock(over: Partial<Parameters<typeof createLaunchLock>[0]> = {}) {
  const events: Array<Omit<TestChannelEvent, 'at'>> = [];
  const l = createLaunchLock({ flagPath, lockPath, emit: (e) => events.push(e), ...over });
  return { l, events };
}

describe('createLaunchLock', () => {
  it('uses the file names the runner sets', () => {
    expect(TEST_CHANNEL_NO_LAUNCH_FLAG).toBe('test-channel-no-launch');
  });

  it('blocks a launch while both flag files exist', () => {
    writeFileSync(flagPath, '');
    writeFileSync(lockPath, '');
    const { l } = lock();
    expect(l.blocks('steam:204360')).toBe(true);
  });

  it('emits launchBlocked naming what was refused, once per refused launch', () => {
    writeFileSync(flagPath, '');
    writeFileSync(lockPath, '');
    const { l, events } = lock();
    l.blocks('steam:204360');
    l.blocks('mod:they-hunger');
    expect(events).toEqual([
      { t: 'launchBlocked', what: 'steam:204360' },
      { t: 'launchBlocked', what: 'mod:they-hunger' },
    ]);
  });

  it('does not block with only the channel flag', () => {
    writeFileSync(flagPath, '');
    const { l, events } = lock();
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not block with neither file', () => {
    const { l, events } = lock();
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not block with only the no-launch file (no channel flag means a normal install)', () => {
    writeFileSync(lockPath, '');
    const { l, events } = lock();
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not block when the channel is not enabled, whatever files exist', () => {
    writeFileSync(flagPath, '');
    writeFileSync(lockPath, '');
    const { l, events } = lock({ enabled: () => false });
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('reads the files at launch time, so the runner can set and clear the lock mid-run', () => {
    writeFileSync(flagPath, '');
    const { l } = lock();
    expect(l.blocks('a')).toBe(false);
    writeFileSync(lockPath, '');
    expect(l.blocks('a')).toBe(true);
    rmSync(lockPath);
    expect(l.blocks('a')).toBe(false);
    writeFileSync(lockPath, '');
    rmSync(flagPath);
    expect(l.blocks('a')).toBe(false);
  });

  it('a file check that throws does not block and does not throw', () => {
    const { l } = lock({ exists: () => { throw new Error('EACCES'); } });
    expect(l.blocks('a')).toBe(false);
  });

  it('an emit that throws still blocks', () => {
    writeFileSync(flagPath, '');
    writeFileSync(lockPath, '');
    const { l } = lock({ emit: () => { throw new Error('socket'); } });
    expect(l.blocks('a')).toBe(true);
  });
});
