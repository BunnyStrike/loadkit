// Plugging the suite's fake pads and seeing whether Loadkit lists them. Shared by the crash, model and
// feel scenarios; nothing here knows about a particular scenario.
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import type { RunContext } from '../context';
import type { FocusInfo, PadPlugResult } from '../helper-client';
import { sleep } from './navigate';
import { waitUntil, type Timing } from './observe';

export type DevicesEvent = Extract<TestChannelEvent, { t: 'devices' }>;

/** Every node a pad's presses may arrive on: its raw node, and Steam's virtual one when Steam made one. */
export const nodesOf = (pad: Pick<PadPlugResult, 'rawNode' | 'steamNode'>): string[] => (pad.steamNode ? [pad.rawNode, pad.steamNode] : [pad.rawNode]);

export const plug = (ctx: Pick<RunContext, 'h'>, model: string, tag: string) => ctx.h.request<PadPlugResult>('pad.plug', { model, tag });

/** `at` is when the pad was removed (monotonic ms). */
export const unplug = (ctx: Pick<RunContext, 'h'>, tag: string) => ctx.h.request<{ at: number }>('pad.unplug', { tag });

/** A mark in the channel log: events after it are new. (Event times cannot do this; the runner has no device clock for "now".) */
export const logMark = (ctx: Pick<RunContext, 'h'>): number => ctx.h.channelLog().length;

/** Loadkit rescans every 3 s, and that is when it would reopen a node that came back under the same path. */
const SAME_LIST_WAIT_MS = 4000;

/**
 * The first `devices` event after `mark` that lists one of `nodes`, or null after `timing.connectMs`. Loadkit reports a
 * changed list and a node it reopened, and it reads only Steam's node for a pad Steam wraps. When Steam keeps that node for the
 * new pad, Loadkit has nothing to report. The event from before `mark` counts then, once a rescan has had time to pass.
 */
export function waitListed(ctx: Pick<RunContext, 'h'>, nodes: string[], mark: number, timing: Pick<Timing, 'connectMs' | 'pollMs'>): Promise<DevicesEvent | null> {
  const lists = (e: TestChannelEvent): e is DevicesEvent => e.t === 'devices' && e.devices.some((d) => nodes.includes(d.path));
  const started = Date.now();
  return waitUntil(
    () => {
      const log = ctx.h.channelLog();
      const fresh = log.slice(mark).find(lists);
      if (fresh) return fresh;
      const last = log.filter((e): e is DevicesEvent => e.t === 'devices').at(-1);
      return last && lists(last) && Date.now() - started >= Math.min(SAME_LIST_WAIT_MS, timing.connectMs) ? last : undefined;
    },
    timing.connectMs,
    timing.pollMs,
  );
}

/** After Loadkit is gone: waits until some window other than its own has focus (Steam's home), so presses reach Steam. */
export const waitForSteam = (ctx: Pick<RunContext, 'h'>, lkPid: number, timing: Pick<Timing, 'focusMs' | 'pollMs'>): Promise<FocusInfo | null> =>
  waitUntil(async () => {
    const f = await ctx.h.request<FocusInfo>('focus.read');
    return f.pid !== null && f.pid !== lkPid && f;
  }, timing.focusMs, timing.pollMs);

/**
 * Two unmeasured presses, so a window that has only just taken focus (and ignores the first presses) does not spoil a sample.
 * The suite's presses only count from what the scenario measures afterwards.
 */
export async function warmUp(ctx: Pick<RunContext, 'h' | 'tag'>, timing: Pick<Timing, 'settleMs'>): Promise<void> {
  for (const button of ['down', 'up']) {
    await ctx.h.request('pad.press', { tag: ctx.tag, button });
    await sleep(timing.settleMs);
  }
}
