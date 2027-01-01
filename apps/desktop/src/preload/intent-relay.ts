import type { NavIntent } from '../shared/types';

export type IntentListener = (intent: NavIntent, node?: string) => void;

/**
 * Hands evdev presses from main to the renderer's listeners. Electron drops a message that arrives on a channel nobody
 * listens to, and the renderer only listens once its input hook has mounted, so a press made while Loadkit is still
 * starting used to vanish without a trace (LOAD-155: the pad took 400-510 ms to work after a start, and the presses it
 * dropped were not even reported). preload listens from the start instead, and a press that arrives with no listener
 * goes to `dropped`, so it can be logged. It is not replayed later: a press that waited could act on a screen the player
 * no longer expects. `listening` runs when the first listener arrives: main shows the window then (main/first-show.ts).
 */
export function createIntentRelay(dropped: IntentListener, listening: () => void = () => {}) {
  const listeners = new Set<IntentListener>();
  let announced = false;
  return {
    receive(intent: NavIntent, node?: string): void {
      if (listeners.size === 0) {
        dropped(intent, node);
        return;
      }
      for (const listener of [...listeners]) listener(intent, node);
    },
    subscribe(listener: IntentListener): () => void {
      listeners.add(listener);
      if (!announced) { announced = true; listening(); }
      return () => { listeners.delete(listener); };
    },
  };
}
