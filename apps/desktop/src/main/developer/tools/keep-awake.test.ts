import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createKeepAwake, INHIBIT_ARGS } from './keep-awake';

function mk(over: { spawnThrows?: boolean; blockerThrows?: boolean } = {}) {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
  const deps = {
    spawn: vi.fn(() => { if (over.spawnThrows) throw new Error('ENOENT'); return child; }),
    blocker: { start: vi.fn(() => { if (over.blockerThrows) throw new Error('no'); return 7; }), stop: vi.fn() },
    onChanged: vi.fn(), log: vi.fn(),
  };
  return { ka: createKeepAwake(deps), deps, child };
}

describe('keep awake', () => {
  it('holds sleep with systemd-inhibit and the power-save blocker, and lets go of both', () => {
    const { ka, deps, child } = mk();
    ka.start();
    expect(deps.spawn).toHaveBeenCalledWith('systemd-inhibit', INHIBIT_ARGS);
    expect(INHIBIT_ARGS).toContain('--what=sleep:idle');
    expect(ka.state()).toEqual({ active: true });
    ka.start();
    expect(deps.spawn).toHaveBeenCalledTimes(1);
    ka.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(deps.blocker.stop).toHaveBeenCalledWith(7);
    expect(ka.state()).toEqual({ active: false });
  });

  it('still holds with the blocker alone when systemd-inhibit is missing', () => {
    const { ka, child } = mk();
    ka.start();
    child.emit('error', new Error('ENOENT'));
    expect(ka.state()).toEqual({ active: true });
  });

  it('says so when neither can hold sleep off', () => {
    const { ka } = mk({ spawnThrows: true, blockerThrows: true });
    ka.start();
    expect(ka.state()).toEqual({ active: false, error: "Couldn't hold sleep off on this machine." });
  });

  it('notices the inhibitor ending by itself', () => {
    const { ka, deps, child } = mk({ blockerThrows: true });
    ka.start();
    deps.onChanged.mockClear();
    child.emit('exit', 1);
    expect(ka.state()).toEqual({ active: false, error: 'Keep awake stopped unexpectedly.' });
    expect(deps.onChanged).toHaveBeenCalled();
  });
});
