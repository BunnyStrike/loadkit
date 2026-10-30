// Timing rules for the controller device suite. Every time here is CLOCK_MONOTONIC ms.

/** Just the slice of the helper client a probe needs, so tests can fake it. */
export type PadPresser = {
  request<T>(op: string, args?: object, timeoutMs?: number): Promise<T>;
};

export type HandbackProbe = {
  startAt: number;
  /**
   * When a press since `since` handed the pad back to Loadkit (monotonic ms), or null. Judged from the timestamps of what
   * the presses did, after they went out, so it may wait briefly for the last press to take effect before saying null.
   */
  lands: (since: number, pressedAt: readonly number[]) => Promise<number | null>;
  /** What a press since `since` reached instead of Loadkit (for example a game window), or null. */
  elsewhere: (since: number) => Promise<string | null>;
  tag: string;
  /** The buttons pressed, in turn (default Down). A screen where one direction only moves once needs two that undo each other. */
  buttons?: readonly string[];
  intervalMs?: number;
  limitMs?: number;
  giveUpMs?: number;
  /** How much train goes out between two judgements once the first (which covers the whole limit) found no landing. */
  chunkMs?: number;
  /** The device's clock now, so a train resumed after a judgement continues from the present instead of bursting the presses it is behind by. */
  now?: () => Promise<number>;
};

/**
 * Presses `buttons` in turn (Down by default) on the pad every `intervalMs` from `startAt`, each scheduled on the helper for `startAt + k * intervalMs`
 * (the helper holds a press until its time, so the cadence is the helper's, not the round trips'). The first stretch covers
 * the whole limit; then it is judged from the timestamps: the first press that took effect in Loadkit gives `ms`, and any
 * press seen elsewhere is a leak. With no landing the train goes on in `chunkMs` stretches until `giveUpMs`; a leak or a
 * landing ends it. A late landing still reports its `ms` but fails.
 */
export async function probeHandback(
  h: PadPresser,
  o: HandbackProbe,
): Promise<{ ms: number | null; pass: boolean; leaks: string[] }> {
  const intervalMs = o.intervalMs ?? 50;
  const limitMs = o.limitMs ?? 500;
  const giveUpMs = o.giveUpMs ?? 5000;
  const chunkMs = o.chunkMs ?? 200;
  const buttons = o.buttons ?? ['down'];
  const pressedAt: number[] = [];
  const leaks: string[] = [];
  // Cumulative from startAt, so a leak reported late is still seen by a later look.
  const lookForLeak = async (): Promise<boolean> => {
    const leak = await o.elsewhere(o.startAt);
    if (leak !== null) leaks.push(leak);
    return leak !== null;
  };
  let ms: number | null = null;
  let offset = 0;
  let sendUpTo = limitMs;
  while (offset <= giveUpMs) {
    for (; offset <= sendUpTo && offset <= giveUpMs; offset += intervalMs) {
      const button = buttons[pressedAt.length % buttons.length]!;
      pressedAt.push((await h.request<{ at: number }>('pad.press', { tag: o.tag, button, at: o.startAt + offset })).at);
    }
    if (await lookForLeak()) break;
    const landed = await o.lands(o.startAt, pressedAt);
    if (landed !== null) {
      ms = landed - o.startAt;
      break;
    }
    if (o.now) {
      const behind = (await o.now()) - (o.startAt + offset);
      if (behind > 0) offset += Math.ceil(behind / intervalMs) * intervalMs;
    }
    sendUpTo = offset + chunkMs - intervalMs;
  }
  // One last look, after the final press or the landing, for a leak that was reported late.
  if (leaks.length === 0) await lookForLeak();
  return { ms, pass: ms !== null && ms <= limitMs && leaks.length === 0, leaks };
}

export type Stats = { n: number; mean: number; median: number; p95: number };

// median averages the two middle values for even n; p95 is nearest-rank on the sorted samples.
export function latencyStats(samples: number[]): Stats {
  if (samples.length === 0) throw new RangeError('latencyStats needs at least one sample');
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = n >> 1;
  const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  return { n, mean, median, p95: sorted[Math.ceil(0.95 * n) - 1]! };
}

/** Loadkit passes when its mean latency is no more than `toleranceMs` above Steam's. */
export function compareLatency(
  loadkit: number[],
  steam: number[],
  toleranceMs = 8,
): { pass: boolean; loadkit: Stats; steam: Stats } {
  const l = latencyStats(loadkit);
  const s = latencyStats(steam);
  return { pass: l.mean <= s.mean + toleranceMs, loadkit: l, steam: s };
}
