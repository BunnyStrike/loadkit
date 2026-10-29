// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../results';
import { createFeel, seededRandom, windowVerdict } from './feel';
import { PAD_NODE, World, type WorldOpts } from './test-world';

// Real waits shrunk to nothing: the world answers instantly on a fake clock.
const FAST = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 50, focusMs: 50, takesPressMs: 0 };

type Cfg = NonNullable<Parameters<typeof createFeel>[1]>;
/** The scenario's waits advance the world's clock instead of taking real time, and `onSleep` sees each one. */
async function run(opts: WorldOpts = {}, cfg: Cfg = {}, onSleep: (ms: number) => void = () => {}) {
  const world = new World(opts);
  const ctx = world.context();
  const sleep = async (ms: number) => {
    onSleep(ms);
    world.now += ms;
  };
  const results = await createFeel(FAST, { minGapMs: 200, spanMs: 0, random: seededRandom(1), sleep, ...cfg }).run(ctx);
  const get = (id: string): CheckResult => {
    const r = results.find((x) => x.id === id);
    if (!r) throw new Error(`no result ${id}; have ${results.map((x) => x.id).join(', ')}`);
    return r;
  };
  return { world, ctx, results, get };
}

describe('feel scenario', () => {
  it('passes every check, fills the latency block, leaves nothing running and the pad unplugged', async () => {
    const { world, ctx, results } = await run();
    expect(results.map((r) => `${r.id}: ${r.status} ${r.detail}`).filter((l) => !/: pass /.test(l))).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(['feel.loadkit.latency', 'feel.steam.latency', 'feel.vsSteam', 'feel.repeat', 'feel.rapid']);
    expect(new Set(results.map((r) => r.scenario))).toEqual(new Set(['feel']));
    expect(ctx.extras.latency).toMatchObject({ loadkit: { n: 30, mean: 12 }, steam: { n: 30, mean: 30 } });
    expect(world.alive()).toEqual([]);
    expect(world.plugged).toBe(false);
  });

  it('writes the exact timing keys: per side mean/median/p95 (and press-to-acted for Loadkit), vsSteam means and delta', async () => {
    const { get } = await run({ loadkitFrameMs: 12, steamFrameMs: 30 });
    expect(get('feel.loadkit.latency').timings).toEqual({ meanMs: 12, medianMs: 12, p95Ms: 12, actedMeanMs: 3, frameMeanMs: 12 });
    expect(get('feel.steam.latency').timings).toEqual({ meanMs: 30, medianMs: 30, p95Ms: 30 });
    expect(get('feel.vsSteam').timings).toEqual({ loadkitMeanMs: 12, steamMeanMs: 30, deltaMs: -18 });
  });

  it('vsSteam: Loadkit half a frame (8 ms) above Steam passes; 8.1 ms above fails', async () => {
    const edge = await run({ loadkitFrameMs: 118, steamFrameMs: 110 });
    expect(edge.get('feel.vsSteam')).toMatchObject({ status: 'pass', timings: { deltaMs: 8 } });
    const over = await run({ loadkitFrameMs: 120, steamFrameMs: 111.9 });
    expect(over.get('feel.vsSteam')).toMatchObject({ status: 'fail' });
    expect(over.get('feel.vsSteam').detail).toMatch(/120 ms.*111\.9 ms/);
    // The sides themselves still pass: only the comparison fails.
    expect(over.get('feel.loadkit.latency').status).toBe('pass');
    expect(over.get('feel.steam.latency').status).toBe('pass');
  });

  it('without a fake pad Steam accepts, the Steam side and the comparison are skipped with that reason and no latency is reported', async () => {
    const { ctx, get } = await run({ steamModel: null });
    expect(get('feel.loadkit.latency').status).toBe('pass');
    for (const id of ['feel.steam.latency', 'feel.vsSteam']) expect(get(id)).toMatchObject({ status: 'skipped', detail: 'no fake pad Steam accepts' });
    expect(ctx.extras.latency).toBeUndefined();
    expect(get('feel.repeat').status).toBe('pass');
  });

  it('Loadkit is timed to the first changed pixel on gamescope\'s capture, exactly like Steam: its frame event is only a breakdown', async () => {
    // Loadkit says it presented a frame 12 ms after the press, but the screen changes at 25 ms: the number is 25.
    const { get, ctx } = await run({ loadkitFrameMs: 12, loadkitPixelMs: 25, steamFrameMs: 30 });
    expect(get('feel.loadkit.latency').timings).toEqual({ meanMs: 25, medianMs: 25, p95Ms: 25, actedMeanMs: 3, frameMeanMs: 12 });
    expect(get('feel.vsSteam').timings).toEqual({ loadkitMeanMs: 25, steamMeanMs: 30, deltaMs: -5 });
    expect(ctx.extras.latency?.loadkit.mean).toBe(25);
    // The capture runs for the Loadkit side (and is stopped), as it does for Steam's.
    const ops = (ctx.h as unknown as { calls: { op: string }[] }).calls.map((c) => c.op);
    expect(ops.filter((o) => o === 'capture.start')).toHaveLength(2);
    expect(ops.filter((o) => o === 'capture.stop')).toHaveLength(2);
  });

  it('a press that changes no pixel of Loadkit\'s screen fails the Loadkit latency check, naming how many', async () => {
    const { get } = await run({ noFrames: true });
    expect(get('feel.loadkit.latency')).toMatchObject({ status: 'fail' });
    expect(get('feel.loadkit.latency').detail).toMatch(/30 of 30 presses changed no frame of Loadkit's screen/);
    expect(get('feel.vsSteam').status).toBe('fail');
  });

  it('a press whose frame change is missing is a missed sample, not borrowed from the next press\'s frame', async () => {
    // One warm-up press acted first, so the 5th sample is the 6th acted press.
    const { get } = await run({ dropFrameAt: 1 + 5 });
    expect(get('feel.loadkit.latency').status).toBe('fail');
    expect(get('feel.loadkit.latency').detail).toMatch(/1 of 30 presses changed no frame of Loadkit's screen/);
    expect(get('feel.vsSteam').status).toBe('fail');
  });

  it('a frame event from before Loadkit acted on the press does not count', async () => {
    const { get } = await run({ strayFrame: true });
    expect(get('feel.loadkit.latency').status).toBe('pass');
    expect(get('feel.loadkit.latency').timings).toMatchObject({ meanMs: 12, medianMs: 12, p95Ms: 12 });
    expect(get('feel.vsSteam').timings).toMatchObject({ loadkitMeanMs: 12 });
  });

  it('steam side: presses that change no frame of Steam\'s home fail the side and the comparison', async () => {
    const some = await run({ steamDropFrame: [2 + 2] }, { minGapMs: 500 });
    expect(some.get('feel.steam.latency').status).toBe('fail');
    expect(some.get('feel.steam.latency').detail).toMatch(/1 of 30 presses changed no frame of Steam's home within 400 ms/);
    expect(some.get('feel.vsSteam')).toMatchObject({ status: 'fail' });
    expect(some.get('feel.vsSteam').detail).toMatch(/not compared/);
    expect(some.ctx.extras.latency).toBeUndefined();
    const all = await run({ steamDropFrame: 'all' });
    expect(all.get('feel.steam.latency').detail).toMatch(/30 of 30 presses changed no frame/);
    expect(all.get('feel.loadkit.latency').status).toBe('pass');
  });

  it('takes 30 samples per side, spaced 400 to 600 ms apart at seeded random offsets', async () => {
    const gaps: number[] = [];
    const { world } = await run({}, { minGapMs: 400, spanMs: 200 }, (ms) => void (ms >= 400 && ms <= 600 && gaps.push(ms)));
    expect(gaps.length).toBeGreaterThanOrEqual(60);
    expect(new Set(gaps).size).toBeGreaterThan(30);
    const again: number[] = [];
    await run({}, { minGapMs: 400, spanMs: 200 }, (ms) => void (ms >= 400 && ms <= 600 && again.push(ms)));
    expect(again).toEqual(gaps);
    expect(world.presses.filter((p) => p.button === 'down' || p.button === 'up').length).toBeGreaterThanOrEqual(60);
  });

  it('does not leave the helper polling focus while it measures: the watch it needs to start Loadkit is switched off straight after', async () => {
    const { ctx } = await run();
    const ops = (ctx.h as unknown as { calls: { op: string }[] }).calls.map((c) => c.op);
    const watching = ops.reduce((on, op) => (op === 'focus.watch' ? true : op === 'focus.unwatch' ? false : on), false);
    expect(watching).toBe(false);
    // And it was off before the first latency press: nothing polls xprop every 10 ms under a latency sample.
    const firstSample = ops.indexOf('capture.start');
    const stateAtSample = ops.slice(0, firstSample).reduce((on, op) => (op === 'focus.watch' ? true : op === 'focus.unwatch' ? false : on), false);
    expect(stateAtSample).toBe(false);
  });

  it('repeat: a 3 s hold repeats after 400 ms, then every 120 ms, and stops with the release', async () => {
    const { get } = await run();
    expect(get('feel.repeat')).toMatchObject({ status: 'pass' });
    expect(get('feel.repeat').timings?.initialDelayMs).toBeCloseTo(400, -1);
    expect(get('feel.repeat').timings?.repeatMs).toBeCloseTo(120, -1);
  });

  it('repeat: the release is the helper\'s real key-up time, not the time it was asked for', async () => {
    // The key-up came 40 ms late; a repeat 30 ms after the asked-for release still happened while the key was down.
    const late = await run({ repeatStuckMs: 30, upLagMs: 40 });
    expect(late.get('feel.repeat')).toMatchObject({ status: 'pass' });
    const stuck = await run({ repeatStuckMs: 30 });
    expect(stuck.get('feel.repeat')).toMatchObject({ status: 'fail' });
    // The hold is requested with waitUp, so the answer carries upAt.
    const calls = (late.ctx.h as unknown as { calls: { op: string; args: { holdMs?: number; waitUp?: boolean } }[] }).calls;
    expect(calls.find((c) => c.op === 'pad.press' && c.args.holdMs !== undefined)?.args.waitUp).toBe(true);
  });

  it('repeat: a repeat after the release, or a slow rate, fails', async () => {
    const stuck = await run({ repeatStuckMs: 100 });
    expect(stuck.get('feel.repeat')).toMatchObject({ status: 'fail' });
    expect(stuck.get('feel.repeat').detail).toMatch(/after the release/);
    const slow = await run({ repeatEveryMs: 200 });
    expect(slow.get('feel.repeat')).toMatchObject({ status: 'fail' });
    expect(slow.get('feel.repeat').detail).toMatch(/every 200 ms/);
  });

  it('rapid: exactly 200 acted presses, alternating up and down, timed 60 ms apart from the first press', async () => {
    const { world, ctx, get } = await run();
    expect(get('feel.rapid')).toMatchObject({ status: 'pass' });
    // After the Loadkit side's 2 warm-up presses, 30 samples and the hold.
    const rapid = world.presses.filter((p) => p.button === 'up' || p.button === 'down').slice(33, 233);
    expect(rapid.slice(0, 4).map((p) => p.button)).toEqual(['up', 'down', 'up', 'down']);
    // The helper is told when to press (the first press plus i * 60), so the spacing does not depend on round trips.
    const asked = (ctx.h as unknown as { calls: { op: string; args: { at?: number } }[] }).calls
      .filter((c) => c.op === 'pad.press' && c.args.at !== undefined).map((c) => c.args.at!);
    expect(asked).toHaveLength(199);
    expect(asked.map((at, i) => at - (rapid[0]!.at + (i + 1) * 60))).toEqual(new Array(199).fill(0));
  });

  it('rapid: 201 acted presses (one doubled via Steam\'s node) fails with the node named', async () => {
    // One warm-up press, the 30 latency presses and the hold each acted once before the rapid run, so its 50th press is the 82nd acted press.
    const { get } = await run({ steamNode: true, doubleAt: 1 + 30 + 1 + 50 });
    const rapid = get('feel.rapid');
    expect(rapid.status).toBe('fail');
    expect(rapid.detail).toMatch(/201 acted presses, expected 200/);
    expect(rapid.detail).toContain('/dev/input/event150');
    expect(rapid.detail).toContain(PAD_NODE);
  });

  it('windowVerdict: each scheduled press must have exactly one acted press in its own window, so a drop and a double do not cancel out', () => {
    const sent = [0, 60, 120, 180, 240];
    expect(windowVerdict(sent, [3, 63, 123, 183, 243])).toEqual({ dropped: [], doubled: [] });
    // Five acted presses in all, yet press 1 got none and press 3 got two.
    expect(windowVerdict(sent, [3, 123, 183, 186, 243])).toEqual({ dropped: [1], doubled: [3] });
    // The last press's window is open-ended.
    expect(windowVerdict(sent, [3, 63, 123, 183, 243, 400])).toEqual({ dropped: [], doubled: [4] });
    // A press acted on before the first scheduled one belongs to no window.
    expect(windowVerdict(sent, [-5, 3, 63, 123, 183, 243])).toEqual({ dropped: [], doubled: [] });
  });

  it('rapid: one press dropped and another doubled are two failures, though the total is still 200', async () => {
    // 'up' presses before the rapid run: 1 warm-up + 15 samples = 16, so the rapid run's 4th up (its press 6) is the 20th.
    // The doubled press is the 150th acted press of the run (any other press in the run will do).
    const { get } = await run({ steamNode: true, doubleAt: 150, dropPress: (b, n) => b === 'up' && n === 20 });
    const rapid = get('feel.rapid');
    expect(rapid.status).toBe('fail');
    expect(rapid.detail).toMatch(/1 dropped/);
    expect(rapid.detail).toMatch(/1 doubled/);
  });

  it('rapid: a press seen on both the raw and the Steam node is one acted press, not two', async () => {
    const { get } = await run({ steamNode: true });
    expect(get('feel.rapid')).toMatchObject({ status: 'pass' });
  });

  it('rapid: presses from a real pad are ignored', async () => {
    const { get, ctx } = await run({ realPadNoise: true });
    expect(ctx.realPads).toHaveLength(1);
    expect(get('feel.rapid')).toMatchObject({ status: 'pass' });
    expect(get('feel.loadkit.latency').status).toBe('pass');
  });

  describe('the launch lock and the tripwire (Task 14b)', () => {
    const opsOf = (world: World) => world.lockOps.map((o) => o.op);
    const CANONICAL = ['feel.loadkit.latency', 'feel.steam.latency', 'feel.vsSteam', 'feel.repeat', 'feel.rapid'];

    it('sets the lock before the first press and clears it after the last', async () => {
      const { world } = await run();
      expect(opsOf(world)).toEqual(['set', 'clear']);
      expect(world.lockOps[0]!.presses).toBe(0);
      expect(world.lockOps[1]!.presses).toBe(world.presses.length);
      expect(world.noLaunch).toBe(false);
    });

    it('refuses to run against a Loadkit whose hello lists no launch lock, before any press', async () => {
      const world = new World({ noLaunchLock: true });
      await expect(createFeel(FAST, { sleep: async () => {} }).run(world.context())).rejects.toThrow(/launch lock/);
      expect(world.presses).toEqual([]);
      expect(world.noLaunch).toBe(false);
      expect(world.alive()).toEqual([]);
      expect(world.plugged).toBe(false);
    });

    it('a refused launch in the latency samples fails that check with the event, presses nothing more, and reports the rest as not run in order', async () => {
      const { world, results, get } = await run({ strayLaunch: { at: 10, game: 'probe' } });
      expect(results.map((r) => r.id)).toEqual(CANONICAL);
      expect(get('feel.loadkit.latency').status).toBe('fail');
      expect(get('feel.loadkit.latency').detail).toMatch(/refused a launch/);
      expect(get('feel.loadkit.latency').evidence?.some((l) => /launchBlocked/.test(l))).toBe(true);
      for (const id of CANONICAL.slice(1)) {
        expect(get(id)).toMatchObject({ status: 'fail' });
        expect(get(id).detail).toMatch(/not run: feel\.loadkit\.latency/);
      }
      expect(world.presses.length).toBeLessThanOrEqual(11);
      expect(world.launched).toEqual([]);
      expect(world.alive()).toEqual([]);
      expect(world.plugged).toBe(false);
      expect(world.noLaunch).toBe(false);
    });

    it('a refused launch during the rapid presses fails feel.rapid and stops the 200 presses early; the earlier checks keep their results', async () => {
      // 2 warm-up + 30 samples + 1 hold = 33 presses before the rapid run.
      const { world, get } = await run({ strayLaunch: { at: 40, game: 'probe' } });
      expect(get('feel.loadkit.latency').status).toBe('pass');
      expect(get('feel.repeat').status).toBe('pass');
      expect(get('feel.rapid').status).toBe('fail');
      expect(get('feel.rapid').detail).toMatch(/refused a launch/);
      expect(get('feel.steam.latency').detail).toMatch(/not run: feel\.rapid/);
      expect(world.presses.length).toBeLessThan(33 + 30);
      expect(world.noLaunch).toBe(false);
    });

    it('a launch that goes out although the lock is set is caught by its URL: fails, the game is stopped, the scenario ends', async () => {
      const { world, get } = await run({ strayLaunch: { at: 10, game: 'halflife' }, lockBroken: true });
      expect(get('feel.loadkit.latency').status).toBe('fail');
      expect(get('feel.loadkit.latency').detail).toMatch(/ExecuteSteamURL steam:\/\/rungameid\/70/);
      expect(get('feel.loadkit.latency').detail).toMatch(/stopped/);
      expect(get('feel.rapid').detail).toMatch(/not run/);
      expect(world.launched).toEqual(['halflife']);
      expect(world.alive()).toEqual([]);
    });

    it('a launch Steam logs no URL for is caught by its process, and one with no visible process by the focus', async () => {
      const proc = await run({ strayLaunch: { at: 10, game: 'halflife' }, lockBroken: true, silentLaunch: true });
      expect(proc.results.find((r) => r.status === 'fail')!.detail).toMatch(/a game process is running/);
      expect(proc.world.alive()).toEqual([]);
      const focus = await run({ strayLaunch: { at: 10, game: 'halflife' }, lockBroken: true, silentLaunch: true, hiddenProc: true });
      expect(focus.results.find((r) => r.status === 'fail')!.detail).toMatch(/focus is app 70/);
    });
  });
});
