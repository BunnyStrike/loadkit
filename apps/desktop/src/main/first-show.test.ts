// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFirstShow } from './first-show';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('waits for both the paint and the input hook, in either order, and shows once', () => {
  for (const order of [['painted', 'inputListening'], ['inputListening', 'painted']] as const) {
    const show = vi.fn(), first = createFirstShow(show);
    first[order[0]]();
    expect(show).not.toHaveBeenCalled();
    first[order[1]]();
    expect(show).toHaveBeenCalledOnce();
    first.painted(); first.inputListening(); vi.advanceTimersByTime(10_000);
    expect(show).toHaveBeenCalledOnce();
  }
});
it('shows the window anyway when the input hook never starts', () => {
  const show = vi.fn();
  createFirstShow(show).painted();
  vi.advanceTimersByTime(1999);
  expect(show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledOnce();
});
it('shows the window soon after the input hook when the paint is never reported', () => {
  const show = vi.fn();
  createFirstShow(show).inputListening();
  vi.advanceTimersByTime(249);
  expect(show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledOnce();
});
it('shows the window in the end when the page never starts', () => {
  const show = vi.fn();
  createFirstShow(show);
  vi.advanceTimersByTime(9_999);
  expect(show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledOnce();
});
it('never shows a window that was closed while it waited', () => {
  const show = vi.fn(), first = createFirstShow(show);
  first.painted(); first.cancel(); first.inputListening(); vi.advanceTimersByTime(10_000);
  expect(show).not.toHaveBeenCalled();
});
