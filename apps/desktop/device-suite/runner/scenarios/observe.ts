// What the handoff scenarios (and the crash scenarios after them) look at: who got a press, where
// the pad went, and the evidence to attach when a check does not pass. The `lands` / `elsewhere`
// builders answer from accumulated state (the channel log, the probe log, Steam's log since a mark)
// and never drain anything, as `probeHandback` asks every press for the same window.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import { DEVICE, LOADKIT_STEAM_APP_ID, type RunContext } from '../context';
import {
  connectChannel,
  type CaptureChange,
  type ChannelHello,
  type ClockNowResult,
  type FocusInfo,
  type LastButtonResult,
  type ProbeLogLine,
  type ProbeLogResult,
  type SteamLogMark,
  type SteamLogSince,
} from '../helper-client';
import type { CheckResult, CheckStatus } from '../results';
import { shq } from '../ssh';
import { sleep } from './navigate';

/** Waits and settle times. The tests shrink them; the device needs the real ones. */
export type Timing = {
  /** After a pad press, before reading Loadkit's nav state (its renderer reports 350 ms later). */
  settleMs: number;
  /** How long `lands` waits for a press to take effect before answering null (about one probe interval). */
  landWaitMs: number;
  pollMs: number;
  /** After presses into a game, how long to keep watching for a late leak. */
  quietMs: number;
  /** For Loadkit's socket to appear, and for a window to take focus. */
  connectMs: number;
  focusMs: number;
  /** A frame change on Steam's home this long after a handback starts counts as Steam reacting (the window leaving also changes frames). */
  steamSettleMs: number;
  /** After Loadkit starts, how long each probe press waits for Loadkit to act on it and report where it went. */
  takesPressMs: number;
  /**
   * From Steam's menu taking focus to the check's first press. Even with no pin at all, Steam gave a press to the game
   * at 25 ms and not at 50 ms (Steam Machine, 2026-11-06), so pressing sooner tests Steam. Loadkit's old route through
   * the `steam` command still leaked at about 200 ms, so this still catches a slow pin.
   */
  menuTakesPadMs: number;
};
export const REAL_TIMING: Timing = {
  settleMs: 400, landWaitMs: 60, pollMs: 20, quietMs: 800, connectMs: 30_000, focusMs: 20_000, steamSettleMs: 250, takesPressMs: 1000, menuTakesPadMs: 100,
};

export type Press = Extract<TestChannelEvent, { t: 'press' }>;
type Nav = Extract<TestChannelEvent, { t: 'nav' }>;
export type Observer = {
  /** When a press since `since` took effect, or null; `pressedAt` is when each probe press so far went down. */
  lands(since: number, pressedAt?: readonly number[]): Promise<number | null>;
  /** The probe's buttons, in turn, when Down alone would not show a landing (see `probeHandback`). */
  buttons?: readonly string[];
  elsewhere(since: number): Promise<string | null>;
  /** Focus reads and the like, kept for the evidence. */
  notes: string[];
  /**
   * A real pad can make this observer see something it should not: the probe game logs it, or it moves Steam's UI.
   * `handback` fails a measurement with this observer if a real pad was pressed during it.
   */
  realPadSensitive?: boolean;
};

/** Every scenario that reads channel events connects through here, so a candidate without a channel stops the run instead of reading as "no leaks". */
export const openChannel = (ctx: Pick<RunContext, 'h'>, timeoutMs: number): Promise<ChannelHello> => connectChannel(ctx.h, timeoutMs);

export async function waitUntil<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, timeoutMs: number, pollMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

/** A press from a real pad (found at preflight) is not the suite's: ignore it everywhere. */
export function isRealPadPress(e: Press, realPads: RunContext['realPads']): boolean {
  if (!e.node) return false;
  const nodes = e.node.split(',');
  return nodes.every((n) => realPads.some((p) => p.node === n));
}

/**
 * Whose press: one with no node (Chromium's path) or a node of the suite's pads is the suite's; one on
 * real pads' nodes only is a real pad's; anything else came from a device the suite did not plug in.
 * `suiteNodes` are every raw and Steam-virtual node of the pads the scenario plugged.
 */
export function whose(e: Press, suiteNodes: string[], realPads: RunContext['realPads']): 'suite' | 'real' | 'other' {
  if (!e.node) return 'suite';
  if (e.node.split(',').some((n) => suiteNodes.includes(n))) return 'suite';
  return isRealPadPress(e, realPads) ? 'real' : 'other';
}

/** The suite's presses (any fate) in [since, until), by node. */
export const suitePresses = (ctx: Pick<RunContext, 'h' | 'realPads'>, suiteNodes: string[], since: number, until = Infinity): Press[] =>
  ctx.h
    .channelLog()
    .filter((e): e is Press => e.t === 'press' && e.at >= since && e.at < until && whose(e, suiteNodes, ctx.realPads) === 'suite');

export const actedSince = (ctx: Pick<RunContext, 'h' | 'realPads'>, since: number, until = Infinity): Press[] =>
  ctx.h
    .channelLog()
    .filter((e): e is Press => e.t === 'press' && e.fate === 'acted' && e.at >= since && e.at < until && !isRealPadPress(e, ctx.realPads));

/** `nav` reports since `since` that differ (route or focus) from the last one before it. */
export function navChangesSince(ctx: Pick<RunContext, 'h'>, since: number): Nav[] {
  const navs = ctx.h.channelLog().filter((e): e is Nav => e.t === 'nav');
  const before = [...navs].reverse().find((n) => n.at < since);
  return navs.filter((n) => n.at >= since && (n.route !== before?.route || n.focus !== before?.focus));
}

export function fmt(e: TestChannelEvent): string {
  const rest = Object.entries(e).filter(([k]) => k !== 't' && k !== 'at').map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
  return `${e.at} ${e.t} ${rest}`;
}

export const describeFocus = (f: FocusInfo) => `window ${f.window}, app ${f.app}, pid ${f.pid}`;

/**
 * Loadkit pinning Steam Input to itself (`steamInput pin`), or to Steam's UI (769) while its menu is up. Not a press going
 * elsewhere while what is in front runs under Loadkit's app id: Loadkit, or a game it started inside its own Steam launch.
 * Over a Steam game it takes that game's config.
 */
export const LOADKIT_PIN_URL = new RegExp(`forceinputappid/(?:${LOADKIT_STEAM_APP_ID}|769)\\b`);
const alsoIgnoring = (ignore?: RegExp) => (ignore ? new RegExp(`${LOADKIT_PIN_URL.source}|${ignore.source}`) : LOADKIT_PIN_URL);

/** Loadkit's crash watcher and quit path close Steam's keyboard, open or not. That sends no press anywhere. */
const STEAM_KEYBOARD_CLOSE = /close\/keyboard/;

export async function strayUrl(ctx: Pick<RunContext, 'h'>, mark: SteamLogMark, ignore?: RegExp): Promise<string | null> {
  const since = await ctx.h.request<SteamLogSince>('steamlog.since', mark);
  const url = since.urls.find((u) => !ignore?.test(u) && !STEAM_KEYBOARD_CLOSE.test(u));
  return url === undefined ? null : `new ExecuteSteamURL ${url}`;
}

// ---- a real pad in the way -----------------------------------------------------------------------
// The probe game cannot always tell a real pad from the suite's fake one (launched through Steam both can look
// like Steam's virtual pad), so a real press during a probe measurement can look like the suite's press landing
// or leaking. The helper watches the real pads' evdev nodes, so the answer comes from there.

export const REAL_PAD_USED = 'a real pad was used during the measurement';
/** A press stamped just before a window starts can be delivered just after it, so the window is looked at from this far before. */
export const REAL_PAD_MARGIN_MS = 20;

/** The device's CLOCK_MONOTONIC now. */
export async function deviceNow(ctx: Pick<RunContext, 'h'>): Promise<number> {
  return (await ctx.h.request<ClockNowResult>('clock.now')).at;
}

/** Whether a real pad's button went down after `since`. The helper refuses (an error, which propagates) when it cannot watch every real pad, so "no" is never a guess. */
export async function realPadPressedSince(ctx: Pick<RunContext, 'h'>, since: number): Promise<boolean> {
  const { at } = await ctx.h.request<LastButtonResult>('realpads.lastButtonAt');
  return at !== null && at > since;
}

/**
 * Runs a measurement whose window starts at `startAt` and that can be repeated (the thing that triggers it
 * happens again, as a Steam menu opening does). If a real pad was pressed during it, the sample is discarded
 * and it runs once more from now; a second real press gives null (the caller fails the check with
 * `REAL_PAD_USED`). The first window starts `REAL_PAD_MARGIN_MS` early; the second does not, or it would
 * count the press that made it run again.
 */
export async function measureWithoutRealPad<T>(
  ctx: Pick<RunContext, 'h'>, startAt: number, run: () => Promise<T>,
): Promise<{ value: T; retried: boolean } | null> {
  const value = await run();
  if (!(await realPadPressedSince(ctx, startAt - REAL_PAD_MARGIN_MS))) return { value, retried: false };
  const again = await deviceNow(ctx);
  const second = await run();
  return (await realPadPressedSince(ctx, again)) ? null : { value: second, retried: true };
}

/** The probe game's log lines in [since, until). */
export async function probeLines(ctx: Pick<RunContext, 'h'>, since: number, until = Infinity): Promise<ProbeLogLine[]> {
  const { lines } = await ctx.h.request<ProbeLogResult>('probe.log');
  return lines.filter((l) => l.at >= since && l.at < until);
}

async function probeLineSince(ctx: Pick<RunContext, 'h'>, since: number): Promise<{ at: number; text: string } | null> {
  const line = (await probeLines(ctx, since))[0];
  return line ? { at: line.at, text: `probe game logged ${line.button} at ${line.at}` } : null;
}

/**
 * Focus moves to the new owner some tens to hundreds of ms after the handoff starts, so a focus that is not Loadkit's is only a
 * leak once it has persisted past the limit. The probe judges after its first stretch (which ends at the limit) and then every
 * stretch after it, so this many looks in a row: the first at the limit, the second one stretch later. Any look at Loadkit resets the count.
 */
export const FOREIGN_FOCUS_LOOKS = 2;
/** A press is stamped by Loadkit a few ms after the pad made it, and focus by the history one poll after it changed: this much is allowed for. */
export const FOCUS_AT_TOLERANCE_MS = 20;

/**
 * Handback to Loadkit: it acts on a press while it has the focus. An acted press with Steam's UI (or anything else) in front
 * is not a landing: the pad is not Loadkit's yet, however it came to act. Elsewhere: the probe game logged one, Steam ran a URL
 * (both at once) other than Loadkit pinning its input to itself, or focus stayed off Loadkit past the limit.
 */
export function toLoadkit(ctx: RunContext, t: Timing, o: { pid: number; mark: SteamLogMark; ignoreUrls?: RegExp; foreignLooks?: number }): Observer {
  const notes: string[] = [];
  const limit = o.foreignLooks ?? FOREIGN_FOCUS_LOOKS;
  let foreign = 0;
  return {
    notes,
    realPadSensitive: true,
    lands: (since) =>
      waitUntil(async () => {
        for (const p of actedSince(ctx, since)) {
          const f = await ctx.h.request<FocusInfo>('focus.at', { at: p.at + FOCUS_AT_TOLERANCE_MS });
          if (f.pid === o.pid) return p.at;
          const note = `Loadkit acted on ${p.intent} at ${p.at} while focus was ${describeFocus(f)}, not Loadkit (pid ${o.pid})`;
          if (!notes.includes(note)) notes.push(note);
        }
        return null;
      }, t.landWaitMs, t.pollMs),
    elsewhere: async (since) => {
      const line = await probeLineSince(ctx, since);
      if (line) return line.text;
      const url = await strayUrl(ctx, o.mark, alsoIgnoring(o.ignoreUrls));
      if (url) return url;
      const f = await ctx.h.request<FocusInfo>('focus.read');
      if (f.pid === o.pid) {
        foreign = 0;
        return null;
      }
      const note = `focus is ${describeFocus(f)}, not Loadkit (pid ${o.pid})`;
      if (++foreign === 1 || foreign >= limit) notes.push(`${note} (look ${foreign})`);
      return foreign >= limit ? `${note} for ${foreign} looks in a row` : null;
    },
  };
}

/** Handback to the probe game: it logs a press. Elsewhere: Loadkit acts on one, or Steam runs a URL. */
export function toProbeGame(ctx: RunContext, t: Timing, o: { mark: SteamLogMark; ignoreUrls?: RegExp }): Observer {
  return {
    notes: [],
    realPadSensitive: true,
    lands: (since) => waitUntil(async () => (await probeLines(ctx, since))[0]?.at, t.landWaitMs, t.pollMs),
    elsewhere: async (since) => {
      const acted = actedSince(ctx, since)[0];
      if (acted) return `Loadkit acted on ${acted.intent} at ${acted.at}`;
      return strayUrl(ctx, o.mark, o.ignoreUrls);
    },
  };
}

/**
 * Handback to Steam, seen as a frame change (the window leaving changes frames too, so only later ones count). After Loadkit
 * goes, Steam shows Loadkit's own page, where Down moves once and then nothing (seen on the device): the probe presses Down
 * and Up in turn so every press it gets moves something, and the look covers the whole train so far, so a late handback is
 * measured instead of missed.
 */
export function toSteam(ctx: RunContext, t: Timing): Observer {
  return {
    notes: [],
    realPadSensitive: true,
    buttons: ['down', 'up'],
    lands: async (since, pressedAt) => {
      const afterAt = since + t.steamSettleMs;
      const timeoutMs = Math.max(t.landWaitMs, (pressedAt?.at(-1) ?? afterAt) + t.landWaitMs - afterAt);
      const r = await ctx.h.request<CaptureChange>('capture.firstChange', { afterAt, timeoutMs }, timeoutMs + 5000);
      return r.at;
    },
    elsewhere: async (since) => {
      const acted = actedSince(ctx, since)[0];
      return acted ? `Loadkit acted on ${acted.intent} at ${acted.at}` : null;
    },
  };
}

// ---- results and evidence ----------------------------------------------------------------------

/** The scenario is the id's first part (`handoff.`, `crash.`, `models.`, `feel.`). */
export function check(id: string, status: CheckStatus, detail: string, extra: { evidence?: string[]; timings?: Record<string, number>; model?: string | null } = {}): CheckResult {
  const { evidence, timings, model } = extra;
  return {
    id, scenario: id.split('.')[0]!, status, detail,
    ...(model ? { model } : {}),
    ...(evidence && evidence.length > 0 ? { evidence } : {}),
    ...(timings && Object.keys(timings).length > 0 ? { timings } : {}),
  };
}

const safeName = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, '_');

/** A screenshot taken on the device and copied to the artifacts dir; the path, or why there is none. */
export async function screenshot(ctx: RunContext, id: string): Promise<string> {
  const remote = `${DEVICE.helperDir}/shot-${safeName(id)}.png`;
  try {
    await ctx.h.request('screenshot', { path: remote });
    // The image comes back as base64 through `exec`, so the Ssh interface needs no file fetch.
    const r = await ctx.ssh.exec(`base64 -w0 ${shq(remote)} && rm -f ${shq(remote)}`, { timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
    mkdirSync(ctx.artifactsDir, { recursive: true });
    const local = join(ctx.artifactsDir, `${safeName(id)}.png`);
    writeFileSync(local, Buffer.from(r.stdout.trim(), 'base64'));
    return local;
  } catch (e) {
    return `screenshot failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

const EVIDENCE_EVENTS = 60;

/** Writes every event to `<id>.trail.txt` in the run's folder, one per line, and says where (or why it could not). */
function saveTrail(ctx: RunContext, id: string, events: TestChannelEvent[]): string {
  try {
    mkdirSync(ctx.artifactsDir, { recursive: true });
    const local = join(ctx.artifactsDir, `${safeName(id)}.trail.txt`);
    writeFileSync(local, `${events.map(fmt).join('\n')}\n`);
    return `the whole trail: ${local}`;
  } catch (e) {
    return `the whole trail could not be saved: ${e instanceof Error ? e.message : String(e)}`;
  }
}
const EVIDENCE_LOG_LINES = 30;

/** What was happening: channel events since `since`, Steam's log lines since the mark, focus reads, and a screenshot. */
export async function evidenceFor(ctx: RunContext, id: string, o: { since: number; mark?: SteamLogMark; notes?: string[] }): Promise<string[]> {
  const out: string[] = [];
  const events = ctx.h.channelLog().filter((e) => e.at >= o.since);
  // The report and the upload keep the last events; the whole trail (a walk can be hundreds of presses) goes beside the screenshot.
  if (events.length > EVIDENCE_EVENTS) out.push(`channel: ${events.length - EVIDENCE_EVENTS} earlier events left out; ${saveTrail(ctx, id, events)}`);
  out.push(...events.slice(-EVIDENCE_EVENTS).map((e) => `channel ${fmt(e)}`));
  if (o.mark) {
    try {
      const log = await ctx.h.request<SteamLogSince>('steamlog.since', o.mark);
      out.push(...log.lines.slice(-EVIDENCE_LOG_LINES).map((l) => `steam log: ${l}`));
    } catch (e) {
      out.push(`steam log unavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  out.push(...(o.notes ?? []));
  try {
    out.push(`focus now: ${describeFocus(await ctx.h.request<FocusInfo>('focus.read'))}`);
  } catch (e) {
    out.push(`focus unreadable: ${e instanceof Error ? e.message : String(e)}`);
  }
  out.push(await screenshot(ctx, id));
  return out;
}

/** A failing check with its evidence. */
export async function failed(ctx: RunContext, id: string, detail: string, o: { since: number; mark?: SteamLogMark; notes?: string[]; timings?: Record<string, number>; model?: string | null }): Promise<CheckResult> {
  return check(id, 'fail', detail, { evidence: await evidenceFor(ctx, id, o), timings: o.timings, model: o.model });
}
