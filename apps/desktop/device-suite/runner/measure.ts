// Timing rules for the controller device suite. Every time here is CLOCK_MONOTONIC ms.

/** Just the slice of the helper client a probe needs, so tests can fake it. */
export type PadPresser = {
  request<T>(op: string, args?: object, timeoutMs?: number): Promise<T>;
};

export type HandbackProbe = {
  startAt: number;
  /**
   * When a press since `since` handed the pad back to Loadkit (monotonic ms), or null. The probe asks
   * right after each press, so this should wait briefly for the press to take effect before saying null.
   */
  lands: (since: number) => Promise<number | null>;
  /** What a press since `since` reached instead of Loadkit (for example a game window), or null. */
  elsewhere: (since: number) => Promise<string | null>;
  tag: string;
  intervalMs?: number;
  limitMs?: number;
  giveUpMs?: number;
};

/**
 * Presses `down` on the pad every `intervalMs` from `startAt` until a press lands in Loadkit,
 * one leaks somewhere else, or `giveUpMs` passes. A late landing still reports its `ms` but
 * fails; a leak stops the probe so it doesn't keep pressing into the wrong window.
 */
export async function probeHandback(
  h: PadPresser,
  o: HandbackProbe,
): Promise<{ ms: number | null; pass: boolean; leaks: string[] }> {
  const intervalMs = o.intervalMs ?? 50;
  const limitMs = o.limitMs ?? 500;
  const giveUpMs = o.giveUpMs ?? 5000;
  const leaks: string[] = [];
  // Cumulative from startAt, so a leak reported late is still seen by a later look.
  const lookForLeak = async (): Promise<boolean> => {
    const leak = await o.elsewhere(o.startAt);
    if (leak !== null) leaks.push(leak);
    return leak !== null;
  };
  let ms: number | null = null;
  for (let offset = 0; offset <= giveUpMs; offset += intervalMs) {
    await h.request<{ at: number }>('pad.press', {
      tag: o.tag,
      button: 'down',
      at: o.startAt + offset,
    });
    if (await lookForLeak()) break;
    const landed = await o.lands(o.startAt);
    if (landed !== null) {
      ms = landed - o.startAt;
      break;
    }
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
