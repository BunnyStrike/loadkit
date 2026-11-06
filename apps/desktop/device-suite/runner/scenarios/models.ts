// Spec scenarios 11-13: each fake pad model drives Loadkit (every mapped button lands once, as the right
// action), two pads at once do not double presses, and the real DualSense is seen by Loadkit. Models
// Steam wraps are also checked on Steam's own home, with Loadkit not running.
import { LOADKIT_PROCESS, STEAM_UI_APP, type RunContext } from '../context';
import { stopAll } from '../cleanup';
import { ChannelNotReachableError, type CaptureChange, type PadPressResult } from '../helper-client';
import type { CheckResult } from '../results';
import { assertIdle, NO_STEAM_PAD, recently, startLoadkit } from './handoffs';
import type { Scenario } from './index';
import { lastNav, sleep, TABS } from './navigate';
import { armSafety, guardPresses, LaunchTripped, notRun, requireLaunchLock, stopLaunched, tripResult, withLaunchLock } from './launch-safety';
import { check, failed, REAL_TIMING, suitePresses, waitUntil, type Press, type Timing } from './observe';
import { logMark, nodesOf, plug, unplug, waitForSteam, waitListed, warmUp, type DevicesEvent } from './pads';

export const MODELS = ['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo', 'generic'] as const;
export const NO_STEAM_MODEL = 'Steam does not take this model';

/**
 * The action Loadkit takes for each button: `BUTTON_INTENT` in src/main/gamepad/intent-state.ts for the
 * face buttons, bumpers and Start, and the d-pad hat for the directions. `back` (select) and `guide`
 * have no Loadkit action and are not pressed.
 */
export const EXPECTED_INTENT: Record<string, string> = {
  a: 'confirm', b: 'back', x: 'altAction', y: 'search', lb: 'tabPrev', rb: 'tabNext', start: 'menu',
  up: 'up', down: 'down', left: 'left', right: 'right',
};

// Presses can change screens (Y searches, X opens a tile's actions, Start opens Settings), and a stray A on a
// library tile launches a game. So every press that is not harmless anywhere states which screen it needs, and
// is sent only after the last `nav` report shows Loadkit there; otherwise the model fails and nothing more is pressed.
// B (back) and the directions are harmless on any screen. A is pressed only when Loadkit has just reported
// Settings with its first nav item focused (an allowlist of one key: where `a` merely selects "Display"), so a
// model without Start (which cannot open Settings) cannot have A checked and fails.
type Needs = 'any' | 'home' | 'settings' | 'settingsEntry';
/** The top bar's routes (`lib/tabs.ts`): where Loadkit is at rest. */
const HOME_ROUTES: readonly string[] = TABS;
const SETTINGS_ROUTE = 'settings';
/**
 * Settings.tsx focuses `settingsNavItemKey('display')` (SettingsSectionNav.tsx: `settings-nav-<id>`) on entry; A on it only selects that section.
 * Unknown, missing, stale or destructive focus all differ from it, so the gate fails closed.
 */
export const SETTINGS_ENTRY_FOCUS = 'settings-nav-display';
/** Loadkit re-reports the settled focus 350 ms after a press (FOCUS_SETTLE_MS), and the route change itself reports the old screen's focus first. */
const SETTINGS_NAV_WAIT_MS = 1500;
/**
 * Y opens the search box, and SteamOS's input module opens Steam's keyboard with it. While the keyboard is up the pad
 * belongs to Steam, so B closes the keyboard and Loadkit must act on nothing. The next B closes the search box, which
 * opens the keyboard again, and one more B closes that (Steam Machine, 2026-11-06). A pad Steam does not take cannot
 * reach the keyboard at all, so those models do not press Y.
 */
const STEAM_KEYBOARD_WAIT_MS = 2000;
const SCRIPT: { button: string; needs: Needs; then?: 'home'; steamKeyboard?: boolean; search?: boolean }[] = [
  { button: 'up', needs: 'any' }, { button: 'down', needs: 'any' }, { button: 'left', needs: 'any' }, { button: 'right', needs: 'any' },
  { button: 'lb', needs: 'any' }, { button: 'rb', needs: 'any' },
  { button: 'x', needs: 'home' }, { button: 'b', needs: 'any' }, { button: 'y', needs: 'home', search: true }, { button: 'b', needs: 'any', search: true, steamKeyboard: true }, { button: 'b', needs: 'any', search: true }, { button: 'b', needs: 'any', search: true, steamKeyboard: true },
  { button: 'start', needs: 'home' }, { button: 'a', needs: 'settingsEntry' }, { button: 'start', needs: 'settings', then: 'home' },
];
/** Back presses allowed to get Loadkit home before a model's script. */
const RECOVER_PRESSES = 3;
/** Steam's home must show a change within this long of a press on a pad it took. */
const STEAM_REACT_MS = 500;
const STEAM_TRIES = 3;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type ModelsConfig = {
  /** How long to wait for Loadkit to report Settings (with the first nav item focused) after the press that opens it. */
  navWaitMs: number;
};

export function createModels(timing: Partial<Timing> = {}, config: Partial<ModelsConfig> = {}): Scenario {
  const t: Timing = { ...REAL_TIMING, ...timing };
  const navWaitMs = config.navWaitMs ?? SETTINGS_NAV_WAIT_MS;
  return { id: 'models', title: 'Pad models (spec 11-13)', timeoutMs: 20 * 60_000, run: (ctx) => runModels(ctx, t, navWaitMs) };
}
export const models = createModels();

type Step = { tag: string; button: string; expect: string; nodes: string[]; needs?: Needs; then?: 'home'; steamKeyboard?: boolean };

const routeNow = (ctx: RunContext): string | null => lastNav(ctx.h.channelLog())?.route ?? null;
/** `any` always; `home` and `settings` by the latest route. `settingsEntry` is judged by `settingsEntryShown`, never here, so this fails closed for it. */
export const atNeeded = (needs: Needs, route: string | null) =>
  needs === 'any' || (route !== null && needs !== 'settingsEntry' && (needs === 'home' ? HOME_ROUTES.includes(route) : route === SETTINGS_ROUTE));

/**
 * True once the latest `nav` report is newer than the press that opened Settings (`openedAt`, the helper's key-down time,
 * on the same monotonic clock) and says route `settings` with the first nav item focused; waits up to `waitMs` for it.
 */
export function settingsEntryShown(ctx: Pick<RunContext, 'h'>, openedAt: number, waitMs: number, pollMs: number): Promise<boolean> {
  return waitUntil(() => {
    const nav = lastNav(ctx.h.channelLog());
    return nav !== null && nav.at > openedAt && nav.route === SETTINGS_ROUTE && nav.focus === SETTINGS_ENTRY_FOCUS;
  }, waitMs, pollMs).then((ok) => ok === true);
}
const where = (route: string | null) => route ?? 'an unknown screen (no nav report yet)';

/**
 * Presses each step in order, each only while Loadkit is on the screen it needs (see SCRIPT); a step that is
 * not safe ends the run there. Then judges every press that was sent by the acted presses before the next one.
 */
async function pressAll(ctx: RunContext, t: Timing, steps: Step[], allNodes: string[], navWaitMs = SETTINGS_NAV_WAIT_MS): Promise<string[]> {
  const sent: { step: Step; at: number }[] = [];
  const problems: string[] = [];
  /** What a press did, judged by the acted presses between it and `until` (the next press, when there is one). */
  const judge = ({ step, at }: { step: Step; at: number }, until?: number): string[] => {
    const acted = suitePresses(ctx, allNodes, at, until).filter((e) => e.fate === 'acted');
    const own = acted.filter((e: Press) => !e.node || e.node.split(',').some((n) => step.nodes.includes(n)));
    const foreign = acted.filter((e) => !own.includes(e));
    const name = `${step.button}`;
    const found: string[] = [];
    if (step.steamKeyboard) {
      if (acted.length > 0) found.push(`${name}: Loadkit acted on ${acted.map((e) => e.intent).join(', ')} behind Steam's keyboard`);
      return found;
    }
    if (own.length === 0) found.push(`${name}: Loadkit acted on nothing`);
    else if (own.length > 1) found.push(`${name}: ${own.length} acted presses (expected 1)`);
    else if (own[0]!.intent !== step.expect) found.push(`${name}: expected ${step.expect}, got ${own[0]!.intent}`);
    if (foreign.length > 0) found.push(`${name}: also acted on a press from another pad (${foreign.map((e) => e.node ?? 'no node').join(', ')})`);
    return found;
  };
  // A press that did the wrong thing leaves Loadkit somewhere unknown (b acting as confirm opens a game's page; the next
  // one would launch it), so the script stops at the first press that is not right and presses nothing else.
  let stoppedAt = -1;
  for (const step of steps) {
    const route = routeNow(ctx);
    if (step.needs === 'settingsEntry') {
      const opener = sent.at(-1);
      if (!opener || !(await settingsEntryShown(ctx, opener.at, navWaitMs, t.pollMs))) {
        const nav = lastNav(ctx.h.channelLog());
        problems.push(`not pressing ${step.button}: Loadkit has not reported Settings with ${SETTINGS_ENTRY_FOCUS} focused since ${opener ? `the ${opener.step.button} press that should have opened it` : 'the start'} (latest report: route ${nav?.route ?? 'none'}, focus ${nav?.focus ?? 'null'})`);
        break;
      }
    } else if (!atNeeded(step.needs ?? 'any', route)) {
      problems.push(`not pressing ${step.button}: Loadkit is on ${where(route)}, not on ${step.needs === 'settings' ? 'Settings' : 'a home screen'}`);
      break;
    }
    if (step.steamKeyboard) {
      const up = await ctx.h.request('focus.wait', { app: STEAM_UI_APP, timeoutMs: STEAM_KEYBOARD_WAIT_MS, since: sent.at(-1)?.at }, STEAM_KEYBOARD_WAIT_MS + 5000).then(() => true, () => false);
      if (!up) {
        problems.push(`not pressing ${step.button}: Steam's keyboard did not open`);
        break;
      }
    }
    const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: step.tag, button: step.button });
    sent.push({ step, at });
    await sleep(t.settleMs);
    // A press that did nothing leaves things as they were (the gates below handle that); one that did the wrong thing does not.
    const wrong = judge(sent.at(-1)!).filter((p) => !p.endsWith('Loadkit acted on nothing'));
    if (wrong.length > 0) {
      stoppedAt = sent.length - 1;
      problems.push(...wrong, `stopped after ${step.button}: nothing else was pressed on a Loadkit in an unknown state`);
      break;
    }
    if (step.then === 'home' && !atNeeded('home', routeNow(ctx))) {
      problems.push(`after the closing ${step.button} Loadkit is on ${where(routeNow(ctx))}, not a home screen`);
      break;
    }
  }
  // Late extras (a press acted on a second time after the next one went out) only show now.
  sent.forEach((p, i) => {
    if (i !== stoppedAt) problems.push(...judge(p, sent[i + 1]?.at));
  });
  return problems;
}

/** Back out of whatever is open until a home screen shows. Returns what is wrong, or null; presses only B. */
async function ensureHome(ctx: RunContext, t: Timing, tag: string): Promise<string | null> {
  for (let presses = 0; ; presses++) {
    const route = routeNow(ctx);
    if (atNeeded('home', route)) return null;
    if (presses === RECOVER_PRESSES) return `Loadkit is on ${where(route)}, not a home screen, and ${presses} back presses did not get it to one, so nothing else was pressed`;
    await ctx.h.request<PadPressResult>('pad.press', { tag, button: 'b' });
    await sleep(t.settleMs);
  }
}

async function buttonsCheck(ctx: RunContext, t: Timing, model: string, navWaitMs: number): Promise<CheckResult> {
  const id = `models.${model}.buttons`;
  const mark = logMark(ctx);
  const pad = await plug(ctx, model, ctx.tag);
  const nodes = nodesOf(pad);
  try {
    const since = recently(ctx);
    if (!(await waitListed(ctx, nodes, mark, t))) return failed(ctx, id, `Loadkit's devices event never listed the ${model} pad (${nodes.join(', ')})`, { since, model });
    // A pad Loadkit has only just opened may swallow its first presses.
    await warmUp(ctx, t);
    // The previous model may have left Loadkit anywhere; the script starts from a home screen or not at all.
    const stuck = await ensureHome(ctx, t, ctx.tag);
    if (stuck) return failed(ctx, id, stuck, { since, model });
    const { buttons } = await ctx.h.request<{ buttons: string[] }>('pad.buttons', { tag: ctx.tag });
    // A needs Settings, which only Start opens: without Start the script has no safe place for A.
    const noSettings = !buttons.includes('start');
    const noKeyboardSteps = pad.steamNode === null && buttons.includes('y');
    const script = noKeyboardSteps ? SCRIPT.filter((s) => !s.search) : SCRIPT;
    const steps = script.filter((s) => buttons.includes(s.button) && !(noSettings && s.button === 'a'))
      .map((s) => ({ ...s, tag: ctx.tag, expect: EXPECTED_INTENT[s.button]!, nodes }));
    const skipped = [...new Set(SCRIPT.filter((s) => !buttons.includes(s.button)).map((s) => s.button))];
    const problems = await pressAll(ctx, t, steps, nodes, navWaitMs);
    if (noSettings && buttons.includes('a')) problems.push('a: not pressed (this model has no start, so Settings, the only screen where a is known to be safe, cannot be opened)');
    if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since, model });
    return check(id, 'pass', `${steps.length} presses each acted once as the right action${skipped.length > 0 ? ` (not on this model: ${skipped.join(', ')})` : ''}${noKeyboardSteps ? ` (Y not pressed: Steam does not take this pad, so it could not close Steam's keyboard)` : ''}`, { model });
  } finally {
    await unplug(ctx, ctx.tag).catch(() => {});
  }
}

/** Two models at once; presses alternate between the pads and each must act once, on its own pad. */
async function twoPadsCheck(ctx: RunContext, t: Timing, out: { listing: DevicesEvent | null }): Promise<CheckResult> {
  const id = 'models.twoPads';
  const second = `${ctx.tag}-2`;
  const mark = logMark(ctx);
  const a = await plug(ctx, 'xbox360', ctx.tag);
  const b = await plug(ctx, 'ds4', second);
  try {
    const since = recently(ctx);
    out.listing = await waitListed(ctx, nodesOf(b), mark, t);
    if (!out.listing || !lists(out.listing, nodesOf(a))) return failed(ctx, id, `Loadkit's devices event never listed both pads (${[...nodesOf(a), ...nodesOf(b)].join(', ')})`, { since });
    await warmUp(ctx, t);
    const na = nodesOf(a);
    const nb = nodesOf(b);
    const steps: Step[] = [
      { tag: ctx.tag, button: 'down', expect: 'down', nodes: na },
      { tag: second, button: 'up', expect: 'up', nodes: nb },
      { tag: ctx.tag, button: 'down', expect: 'down', nodes: na },
      { tag: second, button: 'up', expect: 'up', nodes: nb },
    ];
    const problems = await pressAll(ctx, t, steps, [...na, ...nb]);
    if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since });
    return check(id, 'pass', `${steps.length} presses alternating between a Xbox 360 and a DS4 pad each acted once, on their own pad`);
  } finally {
    await unplug(ctx, second).catch(() => {});
    await unplug(ctx, ctx.tag).catch(() => {});
  }
}
const lists = (e: DevicesEvent, nodes: string[]) => e.devices.some((d) => nodes.includes(d.path));

/** The real DualSense is found in `realpads.list` and by its node in Loadkit's `devices` event; it cannot be pressed, so that is all there is to check. */
async function realDualSenseCheck(ctx: RunContext, listing: DevicesEvent | null): Promise<CheckResult> {
  const id = 'models.realDualSense.seen';
  const pads = await ctx.h.request<{ node: string; name: string; uniq: string }[]>('realpads.list');
  // A DualSense shows up as three nodes (pad, touchpad, motion sensors) sharing one uniq; the pad is the one Loadkit opens.
  const senses = pads.filter((p) => /dualsense/i.test(p.name) && !/touchpad|motion/i.test(p.name));
  if (senses.length === 0) return check(id, 'skipped', 'no real DualSense connected');
  const list = senses.map((p) => `${p.name} (${p.node}, uniq ${p.uniq})`).join(', ');
  const seen = listing ? senses.filter((p) => listing.devices.some((d) => d.path === p.node)) : [];
  if (seen.length > 0) return check(id, 'pass', `Loadkit's devices lists ${list}. It cannot be pressed by the suite, so only that Loadkit sees it is checked`);
  return failed(ctx, id, `${list} is connected but Loadkit's devices event ${listing ? 'does not list it' : 'never arrived'}`, { since: recently(ctx) });
}

/** Why a model's Steam check is skipped, or null when it runs. */
function steamSkip(ctx: RunContext, model: string): string | null {
  if (ctx.steamModel === null) return NO_STEAM_PAD;
  return (ctx.steamModels ?? [ctx.steamModel]).includes(model) ? null : NO_STEAM_MODEL;
}

/** Steam's own home takes the model: it makes a virtual pad, and a press on it changes the screen. */
async function steamCheck(ctx: RunContext, model: string): Promise<CheckResult> {
  const id = `models.${model}.steam`;
  const pad = await plug(ctx, model, ctx.tag);
  try {
    const since = recently(ctx);
    if (pad.steamNode === null) return failed(ctx, id, `Steam made no virtual pad for ${model}`, { since, model });
    for (let i = 0; i < STEAM_TRIES; i++) {
      const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: i % 2 === 0 ? 'down' : 'up' });
      const changed = await ctx.h.request<CaptureChange>('capture.firstChange', { afterAt: at, timeoutMs: STEAM_REACT_MS }, STEAM_REACT_MS + 5000);
      if (changed.at !== null) return check(id, 'pass', `Steam's home changed ${changed.at - at} ms after a press on the ${model} pad`, { model, timings: { steamReactMs: changed.at - at } });
    }
    return failed(ctx, id, `Steam's home did not react to ${STEAM_TRIES} presses on the ${model} pad (virtual node ${pad.steamNode})`, { since, model });
  } finally {
    await unplug(ctx, ctx.tag).catch(() => {});
  }
}

/** One line for the report: why Steam checks were skipped, and for which models. */
function skippedLine(skips: { model: string; reason: string }[]): string | undefined {
  const reasons = [...new Set(skips.map((s) => s.reason))];
  return skips.length === 0 ? undefined : reasons.map((r) => `${r}: ${skips.filter((s) => s.reason === r).map((s) => s.model).join(', ')}`).join('; ');
}

/** Every check, in report order: what an aborted run reports as not run. */
const ALL_IDS = [
  ...MODELS.map((m) => `models.${m}.buttons`), 'models.twoPads', 'models.realDualSense.seen', ...MODELS.map((m) => `models.${m}.steam`),
];

async function runModels(base: RunContext, t: Timing, navWaitMs: number): Promise<CheckResult[]> {
  await assertIdle(base);
  // Every press below is on Loadkit's home, where one wrong press can start a game: the launch lock is set for all of it.
  return withLaunchLock(base, () => runLocked(base, t, navWaitMs));
}

async function runLocked(base: RunContext, t: Timing, navWaitMs: number): Promise<CheckResult[]> {
  /** The context the scenario presses through: the tripwire watches every press once Loadkit is up. */
  let ctx = base;
  /** Set by the first refusal or tripwire hit: nothing else is pressed and the checks left are reported as not run. */
  let tripped: { id: string; error: LaunchTripped } | null = null;
  const guard = async (id: string, model: string | null, fn: () => Promise<CheckResult>): Promise<CheckResult> => {
    let own: CheckResult | undefined;
    try {
      own = await fn();
      await ctx.launchSafety?.check(); // after the check's own settling, so a launch a late press started is seen
      return own;
    } catch (e) {
      if (e instanceof ChannelNotReachableError) throw e;
      if (e instanceof LaunchTripped) {
        tripped = { id, error: e };
        return tripResult(base, id, e, own, model);
      }
      return failed(base, id, message(e), { since: recently(base), model });
    }
  };
  const results: CheckResult[] = [];
  const out: { listing: DevicesEvent | null } = { listing: null };
  try {
    const lk = await startLoadkit(base, t);
    // Before any press: a Loadkit that cannot hold the lock must not be pressed at all.
    requireLaunchLock(lk.hello, 'models');
    ctx = guardPresses(base, await armSafety(base, lk.pid));
    for (const m of MODELS) {
      if (tripped) break;
      results.push(await guard(`models.${m}.buttons`, m, () => buttonsCheck(ctx, t, m, navWaitMs)));
    }
    if (!tripped) results.push(await guard('models.twoPads', null, () => twoPadsCheck(ctx, t, out)));
    if (!tripped) results.push(await guard('models.realDualSense.seen', null, () => realDualSenseCheck(ctx, out.listing)));
    if (!tripped) await steamPhase(ctx, t, lk.pid, results, guard, () => tripped !== null);
  } finally {
    // The game first (only our own processes can be signalled), then Loadkit, so Steam's home is what is left in front.
    const hit = tripped as { id: string; error: LaunchTripped } | null;
    if (hit) {
      const note = await stopLaunched(base);
      const r = results.find((x) => x.id === hit.id);
      if (r) r.detail += `; ${note}`;
    }
    for (const tag of [base.tag, `${base.tag}-2`]) await unplug(base, tag).catch(() => {});
    await stopAll(base.h, [LOADKIT_PROCESS]).catch(() => {});
  }
  if (tripped) {
    const hit = tripped as { id: string; error: LaunchTripped };
    results.push(...notRun(ALL_IDS, results, `${hit.id} ended the scenario (${hit.error.kind === 'refused' ? 'a launch was refused' : 'the tripwire fired'}), so nothing else was pressed`, (id) => {
      const m = id.match(/^models\.(.+)\.steam$/)?.[1];
      return m === undefined ? null : steamSkip(base, m);
    }));
    results.sort((x, y) => ALL_IDS.indexOf(x.id) - ALL_IDS.indexOf(y.id));
  }
  return results;
}

/** With Loadkit stopped, so Steam's home is in front. */
async function steamPhase(
  ctx: RunContext, t: Timing, lkPid: number, results: CheckResult[],
  guard: (id: string, model: string | null, fn: () => Promise<CheckResult>) => Promise<CheckResult>,
  stop: () => boolean,
): Promise<void> {
  const skips = MODELS.flatMap((model) => {
    const reason = steamSkip(ctx, model);
    return reason === null ? [] : [{ model, reason }];
  });
  for (const s of skips) results.push(check(`models.${s.model}.steam`, 'skipped', s.reason, { model: s.model }));
  const line = skippedLine(skips);
  if (line) ctx.extras.skippedModelsReason = line;
  const run = MODELS.filter((m) => !skips.some((s) => s.model === m));
  if (run.length === 0) return;

  await stopAll(ctx.h, [LOADKIT_PROCESS]);
  if (!(await waitForSteam(ctx, lkPid, t))) {
    for (const m of run) results.push(check(`models.${m}.steam`, 'fail', "Steam's home never took focus after Loadkit stopped", { model: m }));
    return;
  }
  await ctx.h.request('capture.start');
  try {
    for (const m of run) {
      if (stop()) break;
      results.push(await guard(`models.${m}.steam`, m, () => steamCheck(ctx, m)));
    }
  } finally {
    await ctx.h.request('capture.stop').catch(() => {});
  }
}
