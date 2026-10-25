import { act, fireEvent, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { doesFocusableExist, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';

/**
 * jsdom has no layout, so spatial navigation has nothing to measure. This gives each focusable control (by its focus key) a place, as
 * `[x, y]`, so the D-pad resolves Up/Down/Left/Right by geometry the way it does on a device. A control with no place goes far to the
 * right. Returns a function that undoes it.
 */
export function placeFocusables(places: Record<string, [number, number]>): () => void {
  const at = (el: HTMLElement): [number, number] => places[el.dataset.focusKey ?? ''] ?? [5000, 5000];
  const props: Record<string, (el: HTMLElement) => number> = {
    offsetLeft: (el) => at(el)[0], offsetTop: (el) => at(el)[1], offsetWidth: () => 150, offsetHeight: () => 40,
  };
  const saved = Object.entries(props).map(([name, get]) => {
    const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return get(this as HTMLElement); } });
    return [name, before] as const;
  });
  return () => saved.forEach(([name, before]) => {
    if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  });
}

/** Every focus key on screen, in page order. */
export const focusKeysOnScreen = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-focusable="true"][data-focus-key]')).map((el) => el.dataset.focusKey!);

/** Whether every control on screen is registered with spatial navigation (a plain button, or one with no node, is not reachable). */
export const unreachableKeys = (): string[] => focusKeysOnScreen().filter((key) => !doesFocusableExist(key));

const ARROWS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' } as const;

/** Presses a D-pad direction and waits for the controller to land on `expected`. */
export async function press(direction: keyof typeof ARROWS, expected: string): Promise<void> {
  fireEvent.keyDown(window, { key: ARROWS[direction] });
  await waitFor(() => expect(getCurrentFocusKey()).toBe(expected));
}

/** Lets the controller's hand-offs (they run a moment after the press that caused them) land inside act, so nothing updates after a test's last line. */
export const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
