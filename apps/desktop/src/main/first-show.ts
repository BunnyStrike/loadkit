/**
 * Shows a new window once it has painted AND its input hook is listening. Showing it at first paint alone put an empty
 * window in front that ignored the controller until the app had started (LOAD-155, LOAD-178).
 *
 * Either signal can fail to come, and a person must still get a window then:
 *  - painted, no hook: shown after `hookWaitMs`.
 *  - hook, no paint: shown after `paintWaitMs`. On Wayland, Electron may never report the paint of a hidden window.
 *    The page is running by then, so this wait is short.
 *  - neither (the page crashed or hangs): shown `maxWaitMs` after the window was created.
 */
export function createFirstShow(show: () => void, { hookWaitMs = 2000, paintWaitMs = 250, maxWaitMs = 10_000 } = {}) {
  let painted = false, listening = false, done = false;
  const timers = [setTimeout(() => finish(), maxWaitMs)];
  const stop = () => {
    done = true;
    timers.forEach(clearTimeout);
  };
  const finish = () => {
    if (done) return;
    stop();
    show();
  };
  const arrived = (waitMs: number) => {
    if (done) return;
    if (painted && listening) finish();
    else timers.push(setTimeout(finish, waitMs));
  };
  return {
    painted(): void {
      painted = true;
      arrived(hookWaitMs);
    },
    inputListening(): void {
      listening = true;
      arrived(paintWaitMs);
    },
    /** The window is gone: never show it. */
    cancel: stop,
  };
}
