// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const BOOT = '6c1f8a3e-0b1d-4c64-8a3f-1d2e3f4a5b6c';
/** Both files the way the runner writes them: holding this boot's id. */
const setLock = () => { writeFileSync(flagPath, `${BOOT}\n`); writeFileSync(lockPath, `${BOOT}\n`); };

function lock(over: Partial<Parameters<typeof createLaunchLock>[0]> = {}) {
  const events: Array<Omit<TestChannelEvent, 'at'>> = [];
  const l = createLaunchLock({ flagPath, lockPath, bootId: () => BOOT, emit: (e) => events.push(e), ...over });
  return { l, events };
}

describe('createLaunchLock', () => {
  it('uses the file names the runner sets', () => {
    expect(TEST_CHANNEL_NO_LAUNCH_FLAG).toBe('test-channel-no-launch');
  });

  it('blocks a launch while both flag files exist', () => {
    setLock();
    const { l } = lock();
    expect(l.blocks('steam:204360')).toBe(true);
  });

  it('emits launchBlocked naming what was refused, once per refused launch', () => {
    setLock();
    const { l, events } = lock();
    l.blocks('steam:204360');
    l.blocks('mod:they-hunger');
    expect(events).toEqual([
      { t: 'launchBlocked', what: 'steam:204360' },
      { t: 'launchBlocked', what: 'mod:they-hunger' },
    ]);
  });

  it('does not block with only the channel flag', () => {
    writeFileSync(flagPath, BOOT);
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
    writeFileSync(lockPath, BOOT);
    const { l, events } = lock();
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not block when the channel is not enabled, whatever files exist', () => {
    setLock();
    const { l, events } = lock({ enabled: () => false });
    expect(l.blocks('steam:204360')).toBe(false);
    expect(events).toEqual([]);
  });

  it('reads the files at launch time, so the runner can set and clear the lock mid-run', () => {
    writeFileSync(flagPath, BOOT);
    const { l } = lock();
    expect(l.blocks('a')).toBe(false);
    writeFileSync(lockPath, BOOT);
    expect(l.blocks('a')).toBe(true);
    rmSync(lockPath);
    expect(l.blocks('a')).toBe(false);
    writeFileSync(lockPath, BOOT);
    rmSync(flagPath);
    expect(l.blocks('a')).toBe(false);
  });

  const failing = (code: string, bad: string, other?: string) => (path: string) => {
    if (path === bad) throw Object.assign(new Error(code), { code });
    if (path === other) return `${BOOT}\n`;
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };

  it('a lock from another boot (or with no boot id in it) does not lock: only a matching boot id does', () => {
    // A device that lost power mid-run leaves both files behind; the normal Loadkit that starts after must not refuse launches.
    for (const content of ['some-other-boot-id', '', '\n']) {
      writeFileSync(flagPath, `${BOOT}\n`);
      writeFileSync(lockPath, content);
      const { l, events } = lock();
      expect(l.blocks('steam:1')).toBe(false);
      expect(events).toEqual([]);
    }
    writeFileSync(lockPath, `${BOOT}\n`);
    writeFileSync(flagPath, 'some-other-boot-id');
    expect(lock().l.blocks('steam:1')).toBe(false);
  });

  it('a boot id that cannot be known never locks', () => {
    setLock();
    expect(lock({ bootId: () => null }).l.blocks('steam:1')).toBe(false);
  });

  it('a file that cannot be read (EACCES, EIO) is not locked either: the one deliberate exception to fail-closed', () => {
    for (const code of ['EACCES', 'EIO', 'ENOTDIR']) {
      const lockBad = lock({ readFile: failing(code, lockPath, flagPath) });
      expect(lockBad.l.blocks('steam:1')).toBe(false);
      expect(lockBad.events).toEqual([]);
      const flagBad = lock({ readFile: failing(code, flagPath, lockPath) });
      expect(flagBad.l.blocks('steam:1')).toBe(false);
      expect(flagBad.events).toEqual([]);
    }
  });

  it('ENOENT on either file is not locked, even when the other cannot be read', () => {
    const { l, events } = lock({ readFile: failing('EACCES', flagPath) }); // lock file ENOENT, flag unreadable
    expect(l.blocks('a')).toBe(false);
    const other = lock({ readFile: failing('EACCES', lockPath) }); // flag file ENOENT, lock unreadable
    expect(other.l.blocks('a')).toBe(false);
    expect(events).toEqual([]);
    expect(other.events).toEqual([]);
  });

  it('with the channel off it never touches the file system or the boot id', () => {
    const readFile = vi.fn(() => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); });
    const bootId = vi.fn(() => BOOT);
    const { l, events } = lock({ enabled: () => false, readFile, bootId });
    expect(l.blocks('a')).toBe(false);
    expect(readFile).not.toHaveBeenCalled();
    expect(bootId).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('an emit that throws still blocks', () => {
    setLock();
    const { l } = lock({ emit: () => { throw new Error('socket'); } });
    expect(l.blocks('a')).toBe(true);
  });
});
