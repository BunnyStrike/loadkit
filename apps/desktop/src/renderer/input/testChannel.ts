import type { RendererTestChannelEvent } from '@shared/test-channel';
import type { LoadkitApi } from '@shared/types';

export interface RendererTestChannel {
  emit(e: RendererTestChannelEvent): void;
  /** Emits `frame` once the browser has painted twice: the first frame that can show whatever changed just before. */
  afterNextFrame(): void;
  /** True once main has said the channel exists; false before that and for good when it does not. Lets callers skip work that only a test run needs. */
  isOn?(): boolean;
  /** True once main has said there is NO channel (or there is no API): nothing emitted is received, so callers can skip building events. False while the answer is pending, so early events are not dropped. */
  isOff?(): boolean;
}

/**
 * The renderer's side of the on-device test channel (shared/test-channel.ts). Asks main once whether the
 * channel exists; when it does not, or the API is absent (tests, harnesses), everything here is a no-op:
 * no IPC, no animation-frame scheduling. Events wait on that one answer, so none is lost or reordered
 * while it is in flight.
 */
export function rendererTestChannel(api: LoadkitApi | undefined = typeof window === 'undefined' ? undefined : window.loadkit): RendererTestChannel {
  const channel = api?.testChannel;
  const enabled = channel ? channel.enabled().catch(() => false) : Promise.resolve(false);
  let on = false;
  let off = !channel;
  void enabled.then((v) => { on = v; off = !v; });
  const whenEnabled = (fn: (c: NonNullable<LoadkitApi['testChannel']>) => void): void => {
    if (!channel) return;
    void enabled.then((on) => { if (on) fn(channel); });
  };
  return {
    isOn: () => on,
    isOff: () => off,
    emit: (e) => whenEnabled((c) => c.emit(e)),
    afterNextFrame: () => whenEnabled((c) => {
      requestAnimationFrame(() => requestAnimationFrame(() => c.emit({ t: 'frame', rendererAt: performance.now() })));
    }),
  };
}
