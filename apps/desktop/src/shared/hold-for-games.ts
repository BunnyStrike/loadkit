/** Puts each intent through `gate` before `forward`, in order: a press waiting on a check is never
 *  overtaken by a later one. Used for both of Loadkit's pad readers: the main process's evdev reader
 *  (main/gamepad/game-gate.ts) and Chromium's Gamepad API in the renderer (useInput.ts). */
export function holdForGames<T>(
  gate: { suspended(): Promise<boolean> },
  forward: (intent: T) => void,
  /** Told about each intent the gate drops; for observers only. */
  onHeld?: (intent: T) => void,
): (intent: T) => void {
  let queue = Promise.resolve();
  return (intent) => {
    queue = queue.then(async () => {
      if (await gate.suspended()) onHeld?.(intent);
      else forward(intent);
    }).catch(() => undefined);
  };
}
