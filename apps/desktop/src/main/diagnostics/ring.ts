export interface Ring {
  push(line: string): void;
  /** A copy of the retained lines, oldest first. Safe to hold onto. */
  snapshot(): string[];
}

/**
 * A bounded record of recent output, attached to error events so we can see what was
 * NOT instrumented. Deliberately tiny and allocation-cheap: it is written on every log
 * line the app produces, forever.
 */
export function createRing(capacity: number): Ring {
  const max = Math.max(1, Math.floor(capacity));
  const lines: string[] = [];
  return {
    push(line) {
      lines.push(line);
      if (lines.length > max) lines.splice(0, lines.length - max);
    },
    snapshot() {
      return [...lines];
    },
  };
}
