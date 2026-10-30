// The Mac side of the device helper's protocol: JSON lines over the helper's stdin/stdout.
// A request is `{id, op, ...args}`; the reply is `{id, ok: true, result}` or `{id, ok: false, error}`.
// Anything with an `ev` key is unsolicited, and channel events arrive as `{ev: 'channel', event}`.
// If stdin closes, or no request arrives for `graceMs`, the helper's watchdog restores the device itself.
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { TestChannelEvent } from '../../src/shared/test-channel';

/** What to put back, which both the helper's watchdog and the runner's cleanup do. */
export type RestorePlan = {
  /** What the app link pointed at before the run. */
  linkTarget: string;
  flagFile: string;
  noLaunchFile: string;
  manualGamesFile: string;
  probeGameId: string;
  lockFile: string;
  /** The suite build this run installed (set once it is on the device): deleted after the link is restored. */
  installedPath?: string;
};

export type HelperEvent = { ev: string; [key: string]: unknown };

// Op results, as the helper replies (`pad.unplug`, `watchdog.*`, `proc.kill` and the like reply with nothing useful).
export type PadPlugResult = { tag: string; rawNode: string; steamNode: string | null };
/** `at` is the key-down; `upAt` (only when the press asked to `waitUp`) is when the key really went up. */
export type PadPressResult = { at: number; upAt?: number };
/** gamescope's focus on :0: null when gamescope names nothing (no window focused, an app id it does not list, no pid for the window). */
export type FocusInfo = { window: number | null; app: number | null; pid: number | null };
export type FocusWaitResult = FocusInfo & { at: number };
export type ChannelHello = { hello: Extract<TestChannelEvent, { t: 'hello' }> };
export type SteamLogSince = { lines: string[]; urls: string[]; appErrors: string[] };
export type CaptureChange = { at: number; framePath: string } | { at: null };
export type ProcFindResult = { pids: number[] };
/** `proc.kill`: `at` is taken just before the signal is sent (monotonic ms). */
export type ProcKillResult = { at: number };
/** One button the probe game received, as it logs it. `name`, `vendor` and `product` say which controller SDL saw it on (null when SDL does not know; absent from lines an older probe wrote). */
export type ProbeLogLine = { at: number; button: string; instance: unknown; name?: string | null; vendor?: number | null; product?: number | null };
export type ProbeLogResult = { lines: ProbeLogLine[] };
export type SteamLogMark = { mark: string | number };
/** `clock.now`: the device's CLOCK_MONOTONIC in ms, the clock every other `at` is on. */
export type ClockNowResult = { at: number };
/** `watching` is how many real controller nodes the helper is reading; the helper answers with an error instead when it could not read one. */
export type LastButtonResult = { at: number | null; watching?: number };

export interface HelperClient {
  /** Rejects with the helper's error text, or `helper timeout: <op>` when no reply comes in `timeoutMs` (default 10 000). */
  request<T>(op: string, args?: object, timeoutMs?: number): Promise<T>;
  /** Unsolicited events from now on (optionally one kind), until the helper goes away. */
  events(kind?: string): AsyncIterable<HelperEvent>;
  /** Every test-channel event so far, in the order the helper relayed them. */
  channelLog(): TestChannelEvent[];
  /** Closes the helper's stdin, which arms its watchdog, so disarm it first when the device is already restored. */
  close(): Promise<void>;
}

/** The slice of a child process the client needs, so tests can fake it. */
export interface HelperProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: () => void): unknown;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const STDERR_TAIL_CHARS = 2000;

type Pending = { op: string; resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout };
type Subscriber = { kind?: string; queue: HelperEvent[]; wake?: () => void };

export function createHelperClient(proc: HelperProcess, opts: { exitWaitMs?: number } = {}): HelperClient {
  const exitWaitMs = opts.exitWaitMs ?? 5000;
  const pending = new Map<number, Pending>();
  const subscribers = new Set<Subscriber>();
  const channel: TestChannelEvent[] = [];
  let nextId = 1;
  let stderrTail = '';
  let gone: Error | null = null;
  let markGone!: () => void;
  const goneSignal = new Promise<void>((resolve) => (markGone = resolve));

  const dispatch = (e: HelperEvent) => {
    if (e.ev === 'channel') channel.push(e.event as TestChannelEvent);
    for (const s of subscribers) {
      if (s.kind !== undefined && s.kind !== e.ev) continue;
      s.queue.push(e);
      s.wake?.();
    }
  };

  const onLine = (line: string) => {
    if (!line.trim()) return;
    let msg: unknown;
    // A line that is not protocol (a stray print, a traceback) surfaces as a `noise` event, never silently.
    try {
      msg = JSON.parse(line);
    } catch {
      return dispatch({ ev: 'noise', line });
    }
    if (typeof msg !== 'object' || msg === null) return dispatch({ ev: 'noise', line });
    const m = msg as Record<string, unknown>;
    if (typeof m.id === 'number') {
      const p = pending.get(m.id);
      if (!p) return; // a reply to a request that already timed out
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok === true) p.resolve(m.result);
      else p.reject(new Error(typeof m.error === 'string' ? m.error : `helper error: ${p.op}`));
    } else if (typeof m.ev === 'string') dispatch(m as HelperEvent);
    else dispatch({ ev: 'noise', line });
  };

  const vanish = () => {
    if (gone) return;
    const tail = stderrTail.trim();
    gone = new Error(tail ? `helper exited: ${tail}` : 'helper exited');
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(gone);
    }
    pending.clear();
    for (const s of subscribers) s.wake?.();
    markGone();
  };

  createInterface({ input: proc.stdout }).on('line', onLine).on('close', vanish);
  proc.once('exit', vanish);
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_CHARS);
  });
  // A write to a helper that already died fails through the request's callback and the exit above;
  // without a listener the stream's own 'error' event would crash the runner.
  proc.stdin.on('error', () => {});

  return {
    request<T>(op: string, args: object = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
      if (gone) return Promise.reject(gone);
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`helper timeout: ${op}`));
        }, timeoutMs);
        pending.set(id, { op, resolve: resolve as (v: unknown) => void, reject, timer });
        proc.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`, (err) => {
          if (!err || !pending.delete(id)) return;
          clearTimeout(timer);
          reject(err);
        });
      });
    },

    events(kind?: string): AsyncIterable<HelperEvent> {
      return {
        [Symbol.asyncIterator]() {
          const sub: Subscriber = { kind, queue: [] };
          subscribers.add(sub);
          return {
            async next() {
              for (;;) {
                const value = sub.queue.shift();
                if (value) return { value, done: false };
                if (gone) return { value: undefined, done: true };
                await new Promise<void>((resolve) => (sub.wake = resolve));
              }
            },
            async return() {
              subscribers.delete(sub);
              return { value: undefined, done: true };
            },
          };
        },
      };
    },

    channelLog: () => [...channel],

    async close() {
      if (gone) return;
      proc.stdin.end();
      const stuck = setTimeout(() => proc.kill('SIGTERM'), exitWaitMs);
      await goneSignal;
      clearTimeout(stuck);
    },
  };
}

/** The candidate Loadkit started without opening its test channel, so nothing it does can be observed. */
export class ChannelNotReachableError extends Error {
  constructor() {
    super('test channel not reachable');
    this.name = 'ChannelNotReachableError';
  }
}

/**
 * Connects the helper to Loadkit's test channel and returns Loadkit's hello. Scenarios call this
 * after starting Loadkit; the runner stops the whole run on the error, since every later check
 * would only fail the same way.
 */
export async function connectChannel(h: Pick<HelperClient, 'request'>, timeoutMs = 15_000): Promise<ChannelHello> {
  try {
    return await h.request<ChannelHello>('channel.connect', { timeoutMs }, timeoutMs + 5000);
  } catch (e) {
    if (e instanceof Error && e.message.includes('test channel not reachable')) throw new ChannelNotReachableError();
    throw e;
  }
}
