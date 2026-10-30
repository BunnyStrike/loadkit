// @vitest-environment node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GAME_PROCESS, LOADKIT_PROCESS, RUNNING_GAME_PROCESS } from '../context';
import type { CheckResult } from '../results';
import {
  createHandoffs, GAMES, NO_STEAM_PAD, startLoadkit, STEAM_SWITCHER_UNVERIFIED, STEAM_UI_UNVERIFIED, STEAM_UI_VERIFIED, type GameId, type GameSpec, type SteamUiVerified,
} from './handoffs';
import { scenarios } from './index';
import { REAL_TIMING } from './observe';
import { REAL_PAD_NODE, World, type WorldOpts } from './test-world';

// Real waits shrunk to nothing: the world answers instantly on a fake clock.
const FAST = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 50, focusMs: 50, takesPressMs: 0 };
const order = (...ids: GameId[]) => ids.map((id) => GAMES.find((g) => g.id === id)!);

// The games as the scenario would run them with none parked, so every path stays covered.
const UNPARKED: GameSpec[] = GAMES.map((g) => ({ ...g, parked: undefined }));
// Every Steam UI script on, switcher included, so the world covers every path.
const ALL_VERIFIED: SteamUiVerified = { menu: true, switcher: true };

async function run(opts: WorldOpts = {}, games = UNPARKED) {
  const world = new World(opts);
  const ctx = world.context();
  const results = await createHandoffs(FAST, games, ALL_VERIFIED).run(ctx);
  const byId = new Map(results.map((r) => [r.id, r]));
  const get = (id: string): CheckResult => {
    const r = byId.get(id);
    if (!r) throw new Error(`no result ${id}; have ${[...byId.keys()].join(', ')}`);
    return r;
  };
  return { world, ctx, results, get };
}
const FAST_TIMING = { ...REAL_TIMING, ...FAST };
const only = (...ids: GameId[]) => GAMES.filter((g) => ids.includes(g.id));

describe('handoff scenario with --only prefixes', () => {
  const runOnly = (entries: string[], opts: WorldOpts = {}, games = UNPARKED) => run({ ...opts, only: entries }, games);

  it('Loadkit pinning Steam Input to itself as it takes focus is not a press going somewhere else', async () => {
    const { world, results } = await runOnly(['handoff.launch'], { pinsInput: true });
    expect(world.steamLines.some((l) => l.includes('forceinputappid/3219050300'))).toBe(true);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.launch:pass']);
  });

  it('Loadkit pinning Steam Input to itself each time it gets focus back is not a press going somewhere else', async () => {
    const { world, results } = await runOnly(['handoff.launch', 'handoff.gameQuit.halflife'], { pinsInput: true });
    expect(world.steamLines.filter((l) => l.includes('forceinputappid/3219050300')).length).toBeGreaterThanOrEqual(2);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.launch:pass', 'handoff.gameQuit.halflife:pass']);
  });

  it('Loadkit pinning its input as a game of its own launch (the probe) takes focus is no leak: that game runs under its app id', async () => {
    const { results } = await runOnly(['handoff.game.probe.lands', 'handoff.game.probe.held'], { pinsOver: ['probe'] });
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.game.probe.lands:pass', 'handoff.game.probe.held:pass']);
  });

  it('Loadkit pinning its input over a Steam game takes that game\'s controller config, so it fails held', async () => {
    const { results } = await runOnly(['handoff.game.halflife.held'], { pinsOver: ['halflife'] });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 'handoff.game.halflife.held', status: 'fail' });
    expect(results[0]!.detail).toMatch(/forceinputappid\/3219050300/);
  });

  it('handoff.launch alone starts Loadkit, checks the handback and launches nothing, presses no Steam menu, quits no way but the cleanup', async () => {
    const { world, results } = await runOnly(['handoff.launch']);
    expect(results.map((r) => r.id)).toEqual(['handoff.launch']);
    expect(results[0]!.status).toBe('pass');
    expect(world.launched).toEqual([]);
    expect(world.steamPresses).toEqual([]);
    expect(world.alive()).toEqual([]);
    expect(world.plugged).toBe(false);
  });

  it('a game that matches no requested prefix is never launched: no navigation, no press, no Steam URL', async () => {
    const { world, results } = await runOnly(['handoff.game.probe']);
    expect(world.launched).toEqual(['probe']);
    expect(world.steamLines.filter((l) => /rungameid\/70\b/.test(l))).toEqual([]);
    expect(results.map((r) => r.id).sort()).toEqual(['handoff.game.probe.held', 'handoff.game.probe.lands']);
    expect(results.every((r) => r.status === 'pass')).toBe(true);
    // Nothing for the other games was even walked to: the only a-presses are the probe's five (Show, Store, the Store option, tile, Play).
    expect(world.presses.filter((p) => p.button === 'a')).toHaveLength(5);
    expect(world.alive()).toEqual([]);
  });

  it('the Steam-side steps of a game run only when asked for', async () => {
    const withoutSteam = await runOnly(['handoff.game.probe']);
    expect(withoutSteam.world.presses.some((p) => p.button === 'guide')).toBe(false);
    const withSteam = await runOnly(['handoff.game.probe', 'handoff.steamMenu.overGame']);
    expect(withSteam.results.map((r) => r.id).sort()).toEqual(['handoff.game.probe.held', 'handoff.game.probe.lands', 'handoff.steamMenu.overGame']);
    expect(withSteam.results.every((r) => r.status === 'pass')).toBe(true);
  });

  it('a later Steam step is reached through the earlier ones, whose results are not reported', async () => {
    const { world, results } = await runOnly(['handoff.switchToGame']);
    expect(results.map((r) => r.id)).toEqual(['handoff.switchToGame']);
    expect(results[0]!.status).toBe('pass');
    expect(world.launched).toEqual(['probe']);
  });

  it('steamMenu.overGame alone needs no switching: no setup guide or a is sent to Steam, only the launch and the menu themselves', async () => {
    const { world, results } = await runOnly(['handoff.steamMenu.overGame']);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.steamMenu.overGame:pass']);
    const count = (b: string) => world.presses.filter((p) => p.button === b).length;
    // `a`: the probe's filter, tile and Play on Loadkit, nothing else. `guide`: the two that open and close the menu under test.
    expect(count('a')).toBe(5);
    expect(count('guide')).toBe(2);
  });

  it('switchToGame alone runs switchToLoadkit first (two switches), unreported', async () => {
    const { world, results } = await runOnly(['handoff.switchToGame']);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.switchToGame:pass']);
    expect(world.presses.filter((p) => p.button === 'guide')).toHaveLength(2);
    expect(world.presses.filter((p) => p.button === 'a')).toHaveLength(5 + 2);
  });

  it('steamMenu.overGame after switchToLoadkit has the game in front: switchToGame runs first, unreported, and the press log shows it', async () => {
    const { world, results } = await runOnly(['handoff.switchToLoadkit', 'handoff.steamMenu.overGame']);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.switchToLoadkit:pass', 'handoff.steamMenu.overGame:pass']);
    // The filter, the tile and Play on Loadkit (5 a), the switch to Loadkit (guide, down, a), the switch back, set up and not reported (guide, down, a), and the menu over the game (guide to open, guide to close).
    const count = (b: string) => world.presses.filter((p) => p.button === b).length;
    expect(count('guide')).toBe(4);
    expect(count('a')).toBe(5 + 2);
    // overGame passed: the game was in front when the menu opened and again when it closed, which Loadkit in front would not give.
  });

  it('switchToLoadkit and switchToGame both asked for run once each, and overGame needs no extra switch after them', async () => {
    const { world, results } = await runOnly(['handoff.switchToLoadkit', 'handoff.switchToGame', 'handoff.steamMenu.overGame']);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.switchToLoadkit:pass', 'handoff.switchToGame:pass', 'handoff.steamMenu.overGame:pass']);
    expect(world.presses.filter((p) => p.button === 'guide')).toHaveLength(4);
  });

  it('handoff runs with the launch lock clear: the lock is never set, and a launch from Loadkit goes through', async () => {
    const { world } = await runOnly(['handoff.game.probe']);
    expect(world.lockOps).toEqual([]);
    expect(world.launched).toEqual(['probe']);
  });

  it('a failing setup step makes the check asked for fail, naming the step, and nothing is reported for the step itself', async () => {
    const { results, world } = await runOnly(['handoff.switchToGame'], { switchFails: true });
    expect(results.map((r) => r.id)).toEqual(['handoff.switchToGame']);
    expect(results[0]).toMatchObject({ status: 'fail' });
    expect(results[0]!.detail).toMatch(/handoff\.switchToLoadkit \(setup for a later check\) failed/);
    // The second switch was never attempted on top of a failed first one.
    expect(world.presses.filter((p) => p.button === 'guide')).toHaveLength(1);
    expect(world.alive()).toEqual([]);
  });

  it('probe.held alone still has the handback press it needs, and reports only held', async () => {
    const { results } = await runOnly(['handoff.game.probe.held']);
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.game.probe.held:pass']);
    expect(results[0]!.detail).not.toMatch(/channel silent/);
  });

  it('two games asked for are the only two launched, in table order', async () => {
    const { world, results } = await runOnly(['handoff.game.halflife', 'handoff.gameQuit.probe']);
    expect(world.launched).toEqual(['halflife', 'probe']);
    expect(results.map((r) => r.id).sort()).toEqual(['handoff.game.halflife.held', 'handoff.gameQuit.probe']);
    expect(results.every((r) => r.status === 'pass')).toBe(true);
    expect(world.alive()).toEqual([]);
  });

  it('the scenario id form still runs every check, and the quit and the Steam menu over Loadkit only when selected', async () => {
    const all = await runOnly(['handoff']);
    expect(all.results.map((r) => r.id)).toContain('handoff.quitLoadkit');
    expect(all.world.launched).toEqual(['halflife', 'theyhunger', 'alanwake', 'probe', 'kiosk']);
    const menu = await runOnly(['handoff.steamMenu.overLoadkit']);
    expect(menu.results.map((r) => r.id)).toEqual(['handoff.steamMenu.overLoadkit']);
    expect(menu.world.launched).toEqual([]);
    const quit = await runOnly(['handoff.quitLoadkit']);
    expect(quit.results.map((r) => r.id)).toEqual(['handoff.quitLoadkit']);
    expect(quit.results[0]!.status).toBe('pass');
  });

  it('a required game that is not ready still fails only the checks asked for', async () => {
    const { results } = await runOnly(['handoff.game.halflife.held'], { library: ['probe'] });
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.game.halflife.held:fail']);
  });
});

describe('Steam UI scripts that are not verified on the device', () => {
  it('the attended pass verified the menu, not the switcher', () => {
    expect(STEAM_UI_VERIFIED).toEqual({ menu: true, switcher: false });
    expect(STEAM_UI_UNVERIFIED).toBe('Steam UI script not verified (attended pass pending)');
    expect(STEAM_SWITCHER_UNVERIFIED).toMatch(/ticket 01a18e1b/);
  });

  it('by default the switches are skipped with the switcher reason and the menu checks run: Guide opens and closes, nothing more', async () => {
    const world = new World({});
    const results = await createHandoffs(FAST, UNPARKED).run(world.context());
    for (const id of ['handoff.switchToLoadkit', 'handoff.switchToGame']) {
      expect(results.find((r) => r.id === id)).toMatchObject({ status: 'skipped', detail: STEAM_SWITCHER_UNVERIFIED });
    }
    expect(results.filter((r) => r.status !== 'pass' && r.status !== 'skipped')).toEqual([]);
    for (const id of ['handoff.steamMenu.overGame', 'handoff.steamMenu.overLoadkit', 'handoff.quitLoadkit']) {
      expect(results.find((r) => r.id === id)?.status).toBe('pass');
    }
    // Two menus, each opened and closed with Guide: no switch script's Guide.
    expect(world.presses.filter((p) => p.button === 'guide')).toHaveLength(4);
    expect(world.alive()).toEqual([]);
  });

  it('with nothing verified every check that presses a script into Steam\'s UI is skipped with that reason, and nothing is pressed into it', async () => {
    const world = new World({});
    const results = await createHandoffs(FAST, UNPARKED, { menu: false, switcher: false }).run(world.context());
    const skipped = ['handoff.switchToLoadkit', 'handoff.switchToGame', 'handoff.steamMenu.overGame', 'handoff.steamMenu.overLoadkit', 'handoff.quitLoadkit'];
    for (const id of skipped) expect(results.find((r) => r.id === id)).toMatchObject({ status: 'skipped', detail: STEAM_UI_UNVERIFIED });
    // The rest still runs and passes.
    expect(results.filter((r) => !skipped.includes(r.id) && r.status !== 'pass')).toEqual([]);
    // No Guide ever, no `a` that reached Steam, and nothing went to Steam's home at all.
    expect(world.presses.some((p) => p.button === 'guide')).toBe(false);
    expect(world.steamPresses).toEqual([]);
    expect(world.alive()).toEqual([]);
  });

  it('with the flag set the Guide scripts run as before', async () => {
    const world = new World({});
    const results = await createHandoffs(FAST, UNPARKED, ALL_VERIFIED).run(world.context());
    expect(results.filter((r) => r.status !== 'pass')).toEqual([]);
    expect(world.presses.some((p) => p.button === 'guide')).toBe(true);
  });

  it('without a Steam-accepted model the reason stays the missing pad', async () => {
    const results = await createHandoffs(FAST).run(new World({ steamModel: null }).context());
    expect(results.find((r) => r.id === 'handoff.steamMenu.overLoadkit')).toMatchObject({ status: 'skipped', detail: NO_STEAM_PAD });
    expect(results.find((r) => r.id === 'handoff.quitLoadkit')).toMatchObject({ status: 'skipped', detail: NO_STEAM_PAD });
  });
});

describe('handback timing', () => {
  it('the probe presses go out on a 50 ms grid from the start, eleven to the limit, not paced by the looks between them', async () => {
    const world = new World({ steamModel: null, only: ['handoff.launch'] });
    const results = await createHandoffs(FAST, GAMES).run(world.context());
    expect(results.map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.launch:pass']);
    const at = world.presses.map((p) => p.at);
    expect(at.length).toBeGreaterThanOrEqual(11);
    at.slice(0, 11).forEach((x, i) => expect(x - at[0]!).toBe(i * 50));
  });

  it('a switch starts its handback clock from the focus change: no settle after the last press, and the wait asks from just before it', async () => {
    const world = new World({ only: ['handoff.switchToLoadkit'] });
    const ctx = world.context();
    const stamps: { op: string; at: number; args: Record<string, unknown> }[] = [];
    const real = ctx.h.request.bind(ctx.h);
    ctx.h.request = (async (op: string, args: Record<string, unknown> = {}, timeoutMs?: number) => {
      stamps.push({ op, at: Date.now(), args });
      return real(op, args, timeoutMs);
    }) as typeof ctx.h.request;
    const results = await createHandoffs({ ...FAST, settleMs: 60 }, GAMES, ALL_VERIFIED).run(ctx);
    expect(results.find((r) => r.id === 'handoff.switchToLoadkit')?.status).toBe('pass');
    // The last focus.wait with `since` is the switch's; the press right before it is the last of its script (`a`).
    const waitIdx = stamps.length - 1 - [...stamps].reverse().findIndex((x) => x.op === 'focus.wait' && typeof x.args.since === 'number');
    expect(waitIdx).toBeGreaterThan(0);
    const lastPress = stamps.slice(0, waitIdx).reverse().find((x) => x.op === 'pad.press')!;
    expect(lastPress.args.button).toBe('a');
    expect(stamps[waitIdx]!.at - lastPress.at).toBeLessThan(40);
    // `since` is the device clock read just before that press.
    const clockBefore = stamps.slice(0, waitIdx).reverse().find((x) => x.op === 'clock.now')!;
    expect(clockBefore.at).toBeLessThanOrEqual(lastPress.at);
    expect(stamps.some((x) => x.op === 'focus.watch')).toBe(true);
  });

  it('the focus watch is switched on for the scenario and off again afterwards', async () => {
    const world = new World({ steamModel: null, only: ['handoff.launch'] });
    const ctx = world.context();
    await createHandoffs(FAST, GAMES).run(ctx);
    const ops = (ctx.h as unknown as { calls: { op: string }[] }).calls.map((c) => c.op);
    expect(ops.indexOf('focus.watch')).toBeGreaterThanOrEqual(0);
    expect(ops.lastIndexOf('focus.unwatch')).toBeGreaterThan(ops.indexOf('focus.watch'));
  });
});

describe('handoff scenario', () => {
  it('a doubled Down that leaves the Store list fails the walk, and no A is pressed on where it went', async () => {
    const { world, get } = await run({ storeOverrun: true, steamModel: null }, UNPARKED.filter((g) => g.id === 'probe'));
    expect(get('handoff.game.probe.held')).toMatchObject({ status: 'fail' });
    expect(get('handoff.game.probe.held').detail).toMatch(/the list is not open, at games-bar::sort/);
    expect(world.presses.filter((p) => p.button === 'a' && p.focus === 'games-bar::sort')).toEqual([]);
  });

  it('with Loadkit\'s reports reaching the runner late, every A it presses is on what its step matched, never one step on', async () => {
    const world = new World({ channelLagMs: 25 });
    const results = await createHandoffs({ ...FAST, landWaitMs: 400, pollMs: 5, focusMs: 400 }, UNPARKED.filter((g) => g.id === 'theyhunger' || g.id === 'probe'), ALL_VERIFIED).run(world.context());
    // Both games were reached and quit (the walks worked), and Loadkit's own Quit is the only other A.
    expect(results.filter((r) => r.id.startsWith('handoff.gameQuit.')).map((r) => `${r.id}:${r.status}`)).toEqual(['handoff.gameQuit.theyhunger:pass', 'handoff.gameQuit.probe:pass']);
    const steps = [...UNPARKED.flatMap((g) => g.launch), { route: 'settings', focusMatches: /^settings-nav-quit$/ }];
    const confirms = world.presses.filter((p) => p.button === 'a' && p.route !== 'menu');
    expect(confirms.length).toBeGreaterThanOrEqual(10);
    for (const p of confirms) {
      const ok = steps.some((s) => (s.route === undefined || s.route === p.route) && ((p.focus !== null && s.focusMatches.test(p.focus)) || (p.label !== null && s.focusMatches.test(p.label))));
      expect(ok, `A on ${p.route}:${p.focus} (${p.label})`).toBe(true);
    }
  }, 30_000);

  it('a Store dropdown that a doubled press opened and closed again is opened once more', async () => {
    // The first Store A is Half-Life's (table order), so it is Half-Life's walk that must open the list once more.
    const { world, get } = await run({ storeDoubleOpens: 1 }, UNPARKED.filter((g) => g.id === 'halflife'));
    expect(get('handoff.game.halflife.held').status).toBe('pass');
    expect(world.launched).toEqual(['halflife']);
    const storeAs = world.presses.filter((p) => p.button === 'a' && p.focus === 'games-bar::store');
    expect(storeAs).toHaveLength(2);
  });

  it('a parked game is skipped with its reason and never walked to or launched', async () => {
    const { world, get } = await run({}, GAMES);
    expect(GAMES.find((g) => g.id === 'alanwake')?.parked).toBeTruthy();
    for (const id of ['handoff.game.alanwake.held', 'handoff.gameQuit.alanwake']) {
      expect(get(id).status).toBe('skipped');
      expect(get(id).detail).toMatch(/^parked: /);
    }
    expect(world.launched).not.toContain('alanwake');
  });

  it('passes every check, leaves nothing running and the pad unplugged', async () => {
    const { world, results, get } = await run();
    expect(results.filter((r) => r.status !== 'pass').map((r) => `${r.id}: ${r.status} ${r.detail}`)).toEqual([]);
    for (const id of [
      'handoff.launch', 'handoff.game.halflife.held', 'handoff.game.theyhunger.held', 'handoff.game.alanwake.held',
      'handoff.game.probe.held', 'handoff.game.probe.lands', 'handoff.game.kiosk.held',
      'handoff.switchToLoadkit', 'handoff.switchToGame', 'handoff.steamMenu.overGame', 'handoff.steamMenu.overLoadkit',
      'handoff.gameQuit.halflife', 'handoff.gameQuit.theyhunger', 'handoff.gameQuit.alanwake', 'handoff.gameQuit.probe',
      'handoff.gameQuit.kiosk', 'handoff.quitLoadkit',
    ]) expect(get(id).status).toBe('pass');
    expect(new Set(results.map((r) => r.scenario))).toEqual(new Set(['handoff']));
    // rig-admin's trend reads timings whose key mentions "handback".
    expect(Object.keys(get('handoff.launch').timings ?? {})[0]).toMatch(/handback/i);
    expect(get('handoff.gameQuit.probe').timings?.handbackMs).toBeLessThanOrEqual(500);
    expect(world.alive()).toEqual([]);
    expect(world.plugged).toBe(false);
  });

  it('a press acted on while the game is in front fails handoff.game.<x>.held with the press as evidence', async () => {
    const { get, ctx } = await run({ leakActedFor: ['halflife'] });
    const held = get('handoff.game.halflife.held');
    expect(held.status).toBe('fail');
    expect(held.detail).toMatch(/Loadkit acted on/);
    expect(held.evidence?.some((l) => /press .*"acted"/.test(l))).toBe(true);
    const shot = held.evidence?.find((l) => l.endsWith('.png'));
    expect(shot && existsSync(join(ctx.artifactsDir, 'handoff.game.halflife.held.png'))).toBe(true);
    // The leak is per game: the next one is judged on its own.
    expect(get('handoff.game.theyhunger.held').status).toBe('pass');
  });

  it('focus leaving the game while it should be in front fails held', async () => {
    const { get } = await run({ stealFocusFrom: ['halflife'], steamModel: null }, only('halflife'));
    expect(get('handoff.game.halflife.held')).toMatchObject({ status: 'fail' });
    expect(get('handoff.game.halflife.held').detail).toMatch(/focus left the game/);
  });

  it('game quit landing on Steam instead of Loadkit fails gameQuit', async () => {
    const { get } = await run({ quitLandsOn: { probe: 'steam' }, steamModel: null }, only('probe'));
    const quit = get('handoff.gameQuit.probe');
    expect(quit.status).toBe('fail');
    expect(quit.detail).toMatch(/focus is .*not Loadkit/);
    expect(quit.evidence?.some((l) => l.startsWith('focus now:'))).toBe(true);
    expect(get('handoff.game.probe.held').status).toBe('pass');
  });

  it('no Steam-accepted model skips steamMenu, the switches and quitLoadkit with the right reason', async () => {
    const { world, results, get } = await run({ steamModel: null });
    for (const id of ['handoff.steamMenu.overLoadkit', 'handoff.steamMenu.overGame', 'handoff.switchToLoadkit', 'handoff.switchToGame', 'handoff.quitLoadkit']) {
      expect(get(id)).toMatchObject({ status: 'skipped', detail: 'no fake pad Steam accepts' });
    }
    expect(NO_STEAM_PAD).toBe('no fake pad Steam accepts');
    // What needs no Steam pad still ran, and Loadkit was still quit through its own menu.
    expect(get('handoff.launch').status).toBe('pass');
    expect(get('handoff.gameQuit.probe').status).toBe('pass');
    expect(results.filter((r) => r.status === 'fail')).toEqual([]);
    expect(world.alive()).toEqual([]);
  });

  it('an optional game not ready is skipped, a required one fails', async () => {
    const { get } = await run({ library: ['halflife', 'probe'] });
    for (const id of ['handoff.game.alanwake.held', 'handoff.gameQuit.alanwake', 'handoff.game.kiosk.held', 'handoff.gameQuit.kiosk']) {
      expect(get(id).status).toBe('skipped');
      expect(get(id).detail).toMatch(/^not ready:/);
    }
    const required = await run({ library: ['halflife', 'probe'] });
    expect(required.get('handoff.game.halflife.held').status).toBe('pass');

    const missing = await run({ library: ['probe'] }, only('halflife', 'probe'));
    expect(missing.get('handoff.game.halflife.held')).toMatchObject({ status: 'fail' });
    expect(missing.get('handoff.game.halflife.held').detail).toMatch(/required game not ready/);
    expect(missing.get('handoff.gameQuit.halflife').status).toBe('fail');
    // A failed game does not stop the ones after it.
    expect(missing.get('handoff.game.probe.held').status).toBe('pass');
  });

  it('a required game whose install check fails is a fail, not a skip', async () => {
    const { get } = await run({ notReady: ['Hunger/liblist.gam'] }, only('theyhunger', 'probe'));
    expect(get('handoff.game.theyhunger.held')).toMatchObject({ status: 'fail' });
    expect(get('handoff.game.theyhunger.held').detail).toMatch(/not installed or not launchable/);
    expect(get('handoff.game.probe.held').status).toBe('pass');
  });

  it('a selection that moves with no acted press still fails held', async () => {
    const { get } = await run({ navOnlyLeakFor: ['halflife'], steamModel: null }, only('halflife'));
    expect(get('handoff.game.halflife.held').status).toBe('fail');
    expect(get('handoff.game.halflife.held').detail).toMatch(/selection moved/);
    expect(get('handoff.game.halflife.held').detail).not.toMatch(/acted on/);
  });

  it('a Steam URL run while the game is in front fails held', async () => {
    const { get } = await run({ urlLeakFor: ['halflife'], steamModel: null }, only('halflife'));
    expect(get('handoff.game.halflife.held').status).toBe('fail');
    expect(get('handoff.game.halflife.held').detail).toMatch(/ExecuteSteamURL steam:\/\/rungameid\/999/);
  });

  it('a held window with a silent channel fails instead of passing vacuously', async () => {
    const { get } = await run({ silentGate: true, steamModel: null }, only('halflife'));
    expect(get('handoff.game.halflife.held')).toMatchObject({ status: 'fail', detail: "no presses reached Loadkit's gate: channel silent?" });
  });

  it('a held window needs a press event for the suite\'s pad: other channel traffic, or a real pad\'s presses, do not count', async () => {
    const noise = await run({ gateNoiseOnly: true, steamModel: null }, only('halflife'));
    expect(noise.get('handoff.game.halflife.held')).toMatchObject({ status: 'fail', detail: "no presses reached Loadkit's gate: channel silent?" });
    const real = await run({ silentGate: true, realPadNoise: true, steamModel: null }, only('halflife'));
    expect(real.get('handoff.game.halflife.held')).toMatchObject({ status: 'fail', detail: "no presses reached Loadkit's gate: channel silent?" });
    // With the gate reporting its held presses it still passes.
    const live = await run({ realPadNoise: true, steamModel: null }, only('halflife'));
    expect(live.get('handoff.game.halflife.held').status).toBe('pass');
  });

  it('presses that reach what is under Steam\'s menu fail the menu checks; the pad came back to the game, so its quit is still judged', async () => {
    const { get } = await run({ menuLeaksToOwner: true }, only('probe'));
    expect(get('handoff.steamMenu.overGame').status).toBe('fail');
    expect(get('handoff.steamMenu.overGame').detail).toMatch(/presses reached the game while Steam's menu was open/);
    expect(get('handoff.gameQuit.probe').status).toBe('pass');
    expect(get('handoff.steamMenu.overLoadkit').status).toBe('fail');
    expect(get('handoff.steamMenu.overLoadkit').detail).toMatch(/reached the Loadkit while Steam's menu was open/);
  });

  it('after Loadkit quits, Steam\'s page moves on alternate Down and Up presses, so the handback lands even where Down moves only once', async () => {
    const { world, get } = await run({ steamPageMovesOnce: true }, only('probe'));
    expect(get('handoff.quitLoadkit').status).toBe('pass');
    expect(world.steamPresses.length).toBeGreaterThan(0);
  });

  it('a Steam that takes the pad late after the quit is measured as late, not missed', async () => {
    const { get } = await run({ steamPageMovesOnce: true, steamTakesPadAfterMs: 700 }, only('probe'));
    expect(get('handoff.quitLoadkit')).toMatchObject({ status: 'fail' });
    expect(get('handoff.quitLoadkit').detail).toMatch(/pad worked only \d+(\.\d+)? ms after Loadkit quit/);
  });

  it('quitLoadkit walks down Settings\' section list to Quit and never into the pane beside it', async () => {
    const { world, get } = await run({}, only('probe'));
    expect(get('handoff.quitLoadkit').status).toBe('pass');
    const inSettings = world.presses.filter((p) => p.route === 'settings');
    expect(inSettings.some((p) => p.focus?.startsWith('settings-layout-'))).toBe(false);
    expect(inSettings.filter((p) => p.button === 'down' && p.focus?.startsWith('settings-nav-')).length).toBeGreaterThanOrEqual(6);
    // The only A pressed in Settings is the one on Quit (the Downs after it probe Steam's home once Loadkit is gone).
    expect(inSettings.filter((p) => p.button === 'a').map((p) => p.focus)).toEqual(['settings-nav-quit']);
  });

  it('a switch that never happens fails switchToLoadkit and stops the sequence', async () => {
    const { get, world } = await run({ switchFails: true }, only('probe'));
    expect(get('handoff.switchToLoadkit').status).toBe('fail');
    expect(get('handoff.gameQuit.probe').status).toBe('fail');
    expect(world.alive()).toEqual([]);
  });

  it('a pin that is never released fails quitLoadkit', async () => {
    const { get } = await run({ noRelease: true }, only('probe'));
    expect(get('handoff.quitLoadkit')).toMatchObject({ status: 'fail' });
    expect(get('handoff.quitLoadkit').detail).toMatch(/never released/);
  });

  it('a real pad in the channel never counts: everything still passes, and cannot land Loadkit\'s handback', async () => {
    const ok = await run({ realPadNoise: true });
    expect(ok.results.filter((r) => r.status !== 'pass')).toEqual([]);
    expect(ok.world.channel.some((e) => e.t === 'press' && e.node === REAL_PAD_NODE)).toBe(true);
    // The real pad's acted press at every probe press must not stand in for Loadkit taking the pad.
    const slow = await run({ realPadNoise: true, loadkitDelayMs: 700 }, only('probe'));
    expect(slow.get('handoff.launch').status).toBe('fail');
  });

  describe('a real pad during a probe measurement', () => {
    it('is looked for after every probe measurement, and a clean one is not repeated', async () => {
      const { ctx, get, results } = await run({ steamModel: null }, only('probe'));
      expect(results.filter((r) => r.status === 'fail')).toEqual([]);
      const calls = (ctx.h as unknown as { calls: { op: string }[] }).calls;
      expect(calls.filter((c) => c.op === 'realpads.lastButtonAt').length).toBeGreaterThanOrEqual(3);
      // Only the two `since` stamps (Loadkit's start, the game's launch): a repeated measurement would read the clock again.
      expect(calls.filter((c) => c.op === 'clock.now')).toHaveLength(2);
      expect(get('handoff.launch').timings?.handbackMs).toBeDefined();
    });

    const REASON = 'a real pad was used during the measurement; handback time not measured, rerun';
    const calls = (ctx: { h: unknown }) => (ctx.h as { calls: { op: string }[] }).calls;

    it('fails the handback at once: no second sample, no pass, no handback time', async () => {
      // The first probe press of the run (handoff.launch's window) comes with a real pad's press, which the probe game logs.
      const { get, ctx } = await run({ onPress: ({ n, probe }, w) => { if (probe && n <= 1) w.realPress(); }, steamModel: null }, only('probe'));
      const launch = get('handoff.launch');
      expect(launch.status).toBe('fail');
      expect(launch.detail).toBe(REASON);
      expect(launch.timings).toBeUndefined();
      expect(launch.evidence?.some((l) => l.endsWith('.png'))).toBe(true);
      expect(calls(ctx).filter((c) => c.op === 'clock.now')).toHaveLength(2);
      // The other checks are judged on their own.
      expect(get('handoff.game.probe.held').status).toBe('pass');
    });

    it('a slow handback with a real press is not turned into a pass by a later sample', async () => {
      const { get } = await run({ loadkitDelayMs: 800, onPress: ({ n, probe }, w) => { if (probe && n <= 1) w.realPress(); }, steamModel: null }, only('probe'));
      expect(get('handoff.launch')).toMatchObject({ status: 'fail', detail: REASON });
    });

    it('without the check a real press would have been read as a leak', async () => {
      const { world } = await run({ onPress: ({ n, probe }, w) => { if (probe && n <= 1) w.realPress(); }, steamModel: null }, only('probe'));
      expect(world.probeLog[0]).toMatchObject({ instance: 2, name: expect.stringMatching(/DualSense/) });
    });

    it('also watches the capture-based handbacks: a real pad moving Steam\'s UI is not the pad landing', async () => {
      const { get } = await run({ onPress: ({ probe }, w) => { if (probe && w.front.kind === 'steam') w.realPress(); } }, only('probe'));
      expect(get('handoff.quitLoadkit')).toMatchObject({ status: 'fail', detail: REASON });
    });

    it('looks from 20 ms before the window starts: a press stamped just before it can be delivered just after', async () => {
      const early = await run({ onPress: ({ n, probe }, w) => { if (probe && n <= 1) w.realPress(w.focusSince - 10); }, steamModel: null }, only('probe'));
      expect(early.get('handoff.launch')).toMatchObject({ status: 'fail', detail: REASON });
      const older = await run({ onPress: ({ n, probe }, w) => { if (probe && n <= 1) w.realPress(w.focusSince - 30); }, steamModel: null }, only('probe'));
      expect(older.get('handoff.launch').status).toBe('pass');
    });

    it('also guards the Steam menu over the game, which reads the probe log itself', async () => {
      let first = true;
      const once = await run({
        onPress: ({ button }, w) => { if (first && button === 'down' && w.front.kind === 'menu') { first = false; w.realPress(); } },
      }, only('probe'));
      expect(once.get('handoff.steamMenu.overGame').status).toBe('pass');
      expect(once.results.filter((r) => r.status !== 'pass')).toEqual([]);

      const always = await run({ onPress: ({ button }, w) => { if (button === 'down' && w.front.kind === 'menu') w.realPress(); } }, only('probe'));
      expect(always.get('handoff.steamMenu.overGame')).toMatchObject({ status: 'fail', detail: 'a real pad was used during the measurement' });
    });
  });

  it('a quit that lands on Steam is put right, so the next game still runs', async () => {
    const { get, world } = await run({ quitLandsOn: { probe: 'steam' }, steamModel: null }, order('probe', 'halflife'));
    expect(get('handoff.gameQuit.probe').status).toBe('fail');
    expect(get('handoff.game.halflife.held').status).toBe('pass');
    expect(get('handoff.gameQuit.halflife').status).toBe('pass');
    expect(world.alive()).toEqual([]);
  });

  it('focus that arrives a little late is not a leak', async () => {
    // The fake world moves focus 80 ms after a quit, so the first probe presses see the old owner.
    const { get } = await run({}, only('probe'));
    expect(get('handoff.gameQuit.probe').status).toBe('pass');
    expect(get('handoff.gameQuit.probe').timings?.handbackMs).toBeGreaterThan(0);
  });

  it('never asks Steam to launch Loadkit while something matching Loadkit still runs', async () => {
    const world = new World();
    const ctx = world.context();
    await ctx.h.request('steam.url', { url: 'steam://rungameid/13825715762712543232' });
    await expect(startLoadkit(ctx, { ...FAST_TIMING })).rejects.toThrow(/still running/);
    expect((ctx.h as ReturnType<World['helper']>).calls.filter((c) => c.op === 'steam.url')).toHaveLength(1);
  });

  it('a required game that cannot be found carries the nav trail and focus read; one never reached is not "not ready"', async () => {
    const missing = await run({ library: ['probe'] }, only('halflife'));
    const held = missing.get('handoff.game.halflife.held');
    expect(held.detail).toMatch(/required game not ready/);
    expect(held.evidence?.some((l) => l.startsWith('channel ') && l.includes(' nav '))).toBe(true);
    expect(held.evidence?.some((l) => l.startsWith('focus now:'))).toBe(true);

    // A first step on a route the d-pad cannot reach is a failure with its own message, not "not ready".
    const wrongRoute: GameSpec = { ...GAMES[0]!, launch: [{ route: 'game-details', focusMatches: /^x$/ }] };
    const stuck = await run({}, [wrongRoute]);
    expect(stuck.get('handoff.game.halflife.held').status).toBe('fail');
    expect(stuck.get('handoff.game.halflife.held').detail).toMatch(/cannot reach/);
    expect(stuck.get('handoff.game.halflife.held').detail).not.toMatch(/not ready/);
  });

  it('a missing test channel fails fast with that message, before any press', async () => {
    const world = new World({ noChannel: true });
    const ctx = world.context();
    await expect(createHandoffs(FAST).run(ctx)).rejects.toThrow('test channel not reachable');
    expect((ctx.h as ReturnType<World['helper']>).calls.some((c) => c.op === 'pad.press')).toBe(false);
    expect(world.plugged).toBe(false);
    expect(world.alive()).toEqual([]);
  });

  it('the pin released after the window closed fails quitLoadkit', async () => {
    const { get } = await run({ releaseAfterClose: true }, only('probe'));
    expect(get('handoff.quitLoadkit').status).toBe('fail');
    expect(get('handoff.quitLoadkit').detail).toMatch(/released after the window closed/);
  });

  it('Loadkit that is slow to take the pad fails handoff.launch with its ms', async () => {
    const { get } = await run({ loadkitDelayMs: 700 }, only('probe'));
    const launch = get('handoff.launch');
    expect(launch.status).toBe('fail');
    expect(launch.detail).toMatch(/only \d+ ms/);
    expect(launch.timings?.handbackMs).toBeGreaterThan(500);
  });

  it('refuses to start when something is already running', async () => {
    const world = new World();
    const ctx = world.context();
    await ctx.h.request('steam.url', { url: 'steam://rungameid/13825715762712543232' });
    await expect(createHandoffs(FAST).run(ctx)).rejects.toThrow(/not idle/);
  });

  it('is registered first in the suite', () => {
    expect(scenarios.map((s) => s.id)).toEqual(['handoff', 'crash', 'models', 'feel']);
  });
});

describe('game process patterns', () => {
  const loadkitReaper = 'reaper SteamLaunch AppId=3219050300 -- /home/deck/Loadkit-0.1.0.AppImage';
  const halflife = 'reaper SteamLaunch AppId=70 -- hl2_linux';
  const probe = 'python3 -I /tmp/loadkit-device-suite/probe_game.py --log x';
  it('RUNNING_GAME_PROCESS skips Loadkit\'s own launch; GAME_PROCESS still stops everything', () => {
    const running = new RegExp(RUNNING_GAME_PROCESS);
    expect([loadkitReaper, halflife, probe].map((c) => running.test(c))).toEqual([false, true, true]);
    const all = new RegExp(GAME_PROCESS);
    expect([loadkitReaper, halflife, probe].map((c) => all.test(c))).toEqual([true, true, true]);
    expect(new RegExp(LOADKIT_PROCESS).test(loadkitReaper)).toBe(true);
  });
  it('LOADKIT_PROCESS also finds Loadkit\'s main process, which only shows its mount path', () => {
    const loadkit = new RegExp(LOADKIT_PROCESS);
    expect(loadkit.test('/tmp/.mount_Loadki9aZxQ/Loadkit --no-sandbox')).toBe(true);
    expect(loadkit.test('/tmp/.mount_Loadki9aZxQ/Loadkit')).toBe(true);
    // not another AppImage's main process, nor a longer name
    expect(loadkit.test('/tmp/.mount_Eden9/Eden --x')).toBe(false);
    expect(loadkit.test('/tmp/.mount_Loadki9aZxQ/LoadkitHelper --x')).toBe(false);
  });
});
