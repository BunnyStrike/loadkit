import { atom, type createStore } from 'jotai';
import type { TelemetryState } from '@shared/telemetry';

type JotaiStore = ReturnType<typeof createStore>;

/** Fail closed: until main answers (or if it never does), no screen is shown and nothing is sent. */
export const telemetryAtom = atom<TelemetryState>({ decided: true, enabled: false, installId: '' });

/** Seed the atom from the main process. Never throws — a failed or malformed answer leaves the
 *  fail-closed default in place (decided: true, enabled: false), same discipline as loadFlagsInto:
 *  the wire payload is untrusted despite the type, since it crossed a process boundary. */
export async function loadTelemetryInto(
  store: JotaiStore,
  api: { get(): Promise<TelemetryState> },
): Promise<void> {
  try {
    const s: Partial<TelemetryState> | null | undefined = await api.get();
    if (!s || typeof s.decided !== 'boolean' || typeof s.enabled !== 'boolean' || typeof s.installId !== 'string') return;
    store.set(telemetryAtom, { decided: s.decided, enabled: s.enabled, installId: s.installId });
  } catch {
    console.warn('[loadkit] could not load telemetry state; report stays off');
  }
}
