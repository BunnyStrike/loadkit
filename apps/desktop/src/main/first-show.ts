/**
 * Shows a new window once it has painted AND its input hook is listening. Showing it at first paint alone put an empty
 * window in front that ignored the controller until the app had started (LOAD-155, LOAD-178). The hook can fail to
 * start, and a person must still get a window then, so `waitMs` after the paint it is shown anyway.
 */
export function createFirstShow(show: () => void, waitMs = 2000) {
  let painted = false, listening = false, done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    show();
  };
  return {
    painted(): void {
      painted = true;
      if (listening) finish();
      else if (!done) timer ??= setTimeout(finish, waitMs);
    },
    inputListening(): void {
      listening = true;
      if (painted) finish();
    },
    /** The window is gone: never show it. */
    cancel(): void {
      done = true;
      clearTimeout(timer);
    },
  };
}
