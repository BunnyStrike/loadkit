import { describe, it, expect } from 'vitest';
import { createRing } from './ring';

describe('createRing', () => {
  it('returns what was pushed, oldest first', () => {
    const ring = createRing(5);
    ring.push('a');
    ring.push('b');
    expect(ring.snapshot()).toEqual(['a', 'b']);
  });

  it('is empty before anything is pushed', () => {
    expect(createRing(5).snapshot()).toEqual([]);
  });

  // The whole point: an app that runs for hours must not accumulate hours of output.
  it('keeps only the most recent `capacity` lines', () => {
    const ring = createRing(3);
    for (const line of ['a', 'b', 'c', 'd', 'e']) ring.push(line);
    expect(ring.snapshot()).toEqual(['c', 'd', 'e']);
  });

  it('survives a burst far larger than its capacity', () => {
    const ring = createRing(3);
    for (let i = 0; i < 10_000; i += 1) ring.push(`line ${i}`);
    expect(ring.snapshot()).toEqual(['line 9997', 'line 9998', 'line 9999']);
  });

  // snapshot() is handed to a batch that is serialized later. If it aliased internal
  // state, a later push would silently rewrite an already-captured error report.
  it('returns a copy, not a live view', () => {
    const ring = createRing(3);
    ring.push('a');
    const taken = ring.snapshot();
    ring.push('b');
    expect(taken).toEqual(['a']);
  });

  it('treats a capacity below one as one', () => {
    const ring = createRing(0);
    ring.push('a');
    ring.push('b');
    expect(ring.snapshot()).toEqual(['b']);
  });
});
