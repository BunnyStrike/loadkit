import type { IpcMainLike } from '../flags/ipc';
import type { TelemetryResult, TelemetryState } from '../../shared/telemetry';

export interface TelemetryIpcDeps {
  getState(): TelemetryState;
  /** All three MAY THROW (a failed write) — surfaced as ok:false so the UI never shows a state
   *  that was not saved. Same contract as flags/ipc.ts setBeta. */
  decide(on: boolean): void;
  setEnabled(on: boolean): void;
  resetInstallId(): void;
}

const attempt = (fn: () => void): TelemetryResult => {
  try {
    fn();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

/** Always registered: these channels are how consent is given and withdrawn. */
export function registerTelemetryIpc(ipc: IpcMainLike, deps: TelemetryIpcDeps): void {
  ipc.handle('loadkit:telemetry:get', (): TelemetryState => deps.getState());
  ipc.handle('loadkit:telemetry:decide', (_e: unknown, on: boolean): TelemetryResult => attempt(() => deps.decide(on)));
  ipc.handle('loadkit:telemetry:setEnabled', (_e: unknown, on: boolean): TelemetryResult => attempt(() => deps.setEnabled(on)));
  ipc.handle('loadkit:telemetry:resetInstallId', (): TelemetryResult => attempt(() => deps.resetInstallId()));
}
