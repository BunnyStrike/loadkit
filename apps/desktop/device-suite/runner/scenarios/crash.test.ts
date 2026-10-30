// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../results';
import { createCrash } from './crash';
import { World, type WorldOpts } from './test-world';

const FAST = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 50, focusMs: 50, takesPressMs: 0 };
const WATCH = { watchMs: 0, holdMs: 5000, unplugAfterMs: 0 };

async function run(opts: WorldOpts = {}) {
  const world = new World(opts);
  const ctx = world.context();
  const results = await createCrash(FAST, WATCH).run(ctx);
  const get = (id: string): CheckResult => {
    const r = results.find((x) => x.id === id);
    if (!r) throw new Error(`no result ${id}; have ${results.map((x) => x.id).join(', ')}`);
    return r;
  };
  return { world, ctx, results, get };
}
const IDS = ['crash.killLoadkit.idle', 'crash.killLoadkit.inGame', 'crash.killGame', 'crash.replug'];

describe('crash scenario', () => {
  it('runs with the launch lock clear: it launches a game on purpose, so the lock is never set', async () => {
    const { world, results } = await run();
    expect(world.lockOps).toEqual([]);
    expect(world.noLaunch).toBe(false);
    expect(world.launched.length).toBeGreaterThan(0);
    expect(results.every((r) => r.status === 'pass')).toBe(true);
  });

  it('passes every check, leaves nothing running and the pad unplugged', async () => {
    const { world, results } = await run();
    expect(results.map((r) => `${r.id}: ${r.status} ${r.detail}`).filter((l) => !/: pass /.test(l))).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(IDS);
    expect(new Set(results.map((r) => r.scenario))).toEqual(new Set(['crash']));
    expect(world.alive()).toEqual([]);
    expect(world.plugged).toBe(false);
  });

  it('kills Loadkit\'s main process with SIGKILL, and starts it again only after nothing of it is left', async () => {
    const { world, ctx } = await run();
    const calls = (ctx.h as unknown as { calls: { op: string; args: Record<string, unknown> }[] }).calls;
    const sigkills = calls.filter((c) => c.op === 'proc.kill' && c.args.signal === 'SIGKILL');
    expect(sigkills.length).toBeGreaterThanOrEqual(2);
    // The world refuses a Loadkit launch while one is alive, so a passing run proves the guard held.
    expect(calls.filter((c) => c.op === 'steam.url').length).toBeGreaterThanOrEqual(5);
    expect(world.steamLines.some((l) => l.includes('forceinputappid/0'))).toBe(true);
  });

  it('killLoadkit: no release within 500 ms fails, whether it never comes or comes late', async () => {
    for (const killReleaseMs of [null, 700]) {
      const { get } = await run({ killReleaseMs });
      for (const id of ['crash.killLoadkit.idle', 'crash.killLoadkit.inGame']) {
        expect(get(id).status).toBe('fail');
        expect(get(id).detail).toMatch(/no release within 500 ms/);
      }
      // The other checks are judged on their own.
      expect(get('crash.killGame').status).toBe('pass');
      expect(get('crash.replug').status).toBe('pass');
    }
  });

  it('killLoadkit.idle: records the release time; a release at 470 ms passes', async () => {
    const { get } = await run({ killReleaseMs: 470 });
    expect(get('crash.killLoadkit.idle').status).toBe('pass');
    expect(get('crash.killLoadkit.idle').timings?.releaseMs).toBe(470);
  });

  it('killLoadkit: the release is timed from the kill itself, 500 ms inclusive', async () => {
    const at = await run({ killReleaseMs: 500 });
    expect(at.get('crash.killLoadkit.idle').status).toBe('pass');
    expect(at.get('crash.killLoadkit.idle').timings?.releaseMs).toBe(500);
    const over = await run({ killReleaseMs: 501 });
    expect(over.get('crash.killLoadkit.idle').status).toBe('fail');
    expect(over.get('crash.killLoadkit.idle').detail).toMatch(/released after 501 ms/);
  });

  it('killLoadkit: a release line from before the kill is not this kill\'s release', async () => {
    const { get } = await run({ killReleaseMs: -100 });
    for (const id of ['crash.killLoadkit.idle', 'crash.killLoadkit.inGame']) {
      expect(get(id).status).toBe('fail');
      expect(get(id).detail).toMatch(/no release within 500 ms \(a release line came 100 ms before the kill/);
    }
  });

  it('replug: a pad that swallows its first presses after being plugged in does not fail the check', async () => {
    const { get } = await run({ swallowAfterReplug: 2 });
    expect(get('crash.replug').status).toBe('pass');
  });

  it('killLoadkit.idle without a fake pad Steam accepts still checks the release and says Steam was not checked', async () => {
    const { get } = await run({ steamModel: null });
    expect(get('crash.killLoadkit.idle')).toMatchObject({ status: 'pass' });
    expect(get('crash.killLoadkit.idle').detail).toMatch(/Steam taking the pad not checked/);
  });

  it('killLoadkit.inGame: the game keeps the pad after Loadkit dies', async () => {
    const { get, world } = await run();
    expect(get('crash.killLoadkit.inGame').status).toBe('pass');
    expect(world.probeLog.length).toBeGreaterThan(0);
  });

  it('a real pad used during a handback fails it with that reason, whichever observer reads it, and never prints an unknown time', async () => {
    const { results, get } = await run({ onPress: ({ probe }, w) => { if (probe) w.realPress(); } });
    for (const id of ['crash.killLoadkit.idle', 'crash.killLoadkit.inGame', 'crash.killGame']) {
      expect(get(id).status).toBe('fail');
      expect(get(id).detail).toMatch(/a real pad was used during the measurement; handback time not measured, rerun/);
      expect(get(id).detail).not.toMatch(/\?/);
    }
    expect(results.map((r) => r.detail).join('\n')).not.toMatch(/\? ms/);
  });

  it('killGame: a handback that lands on Steam instead of Loadkit fails', async () => {
    const { get } = await run({ quitLandsOn: { probe: 'steam' } });
    expect(get('crash.killGame').status).toBe('fail');
    expect(get('crash.killGame').detail).toMatch(/not Loadkit/);
    expect(get('crash.replug').status).toBe('pass');
  });

  it('replug: a held direction that keeps repeating after the unplug fails', async () => {
    const { get } = await run({ stuckAfterUnplug: true });
    expect(get('crash.replug').status).toBe('fail');
    expect(get('crash.replug').detail).toMatch(/kept repeating/);
  });

  it('replug: Loadkit\'s devices must list the pad again, or the check fails', async () => {
    const ok = await run();
    expect(ok.get('crash.replug').status).toBe('pass');
    expect(ok.world.channel.filter((e) => e.t === 'devices').length).toBeGreaterThanOrEqual(3);
    const lost = await run({ noDevicesEvents: true });
    expect(lost.get('crash.replug').status).toBe('fail');
    expect(lost.get('crash.replug').detail).toMatch(/devices event never listed/);
  });
});
