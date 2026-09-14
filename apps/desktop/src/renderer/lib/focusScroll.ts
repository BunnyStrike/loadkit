export function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

/**
 * New scroll offset (top or left) that places `nodeCenter` at `bandCenter`.
 * Scrolling forward by `delta` moves the node backward by `delta`, so the
 * required delta is `nodeCenter - bandCenter`. Axis-agnostic and pure so it is
 * unit-testable without a real layout (jsdom gives zeroed rects).
 */
export function centerScroll(current: number, nodeCenter: number, bandCenter: number, max: number): number {
  return clamp(current + nodeCenter - bandCenter, 0, Math.max(0, max));
}
