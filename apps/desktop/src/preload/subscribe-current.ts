/** Subscribe to pushed values AND receive the current one immediately.
 *  A push that fired before the renderer subscribed is lost, so the subscriber also fetches once;
 *  a push that arrives while that fetch is in flight is newer and wins over the fetch result. */
export function subscribeWithCurrent<T>(
  fetchCurrent: () => Promise<T>,
  subscribe: (listener: (value: T) => void) => () => void,
  cb: (value: T) => void,
): () => void {
  let live = true;
  let pushed = false;
  const unsubscribe = subscribe(value => { pushed = true; if (live) cb(value); });
  void fetchCurrent().then(value => { if (live && !pushed) cb(value); }, () => { /* the next push still arrives */ });
  return () => { live = false; unsubscribe(); };
}
