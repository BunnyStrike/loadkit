import type { FlagName, FlagMap, FlagState, SetBetaResult } from '../../shared/flags';

/** The slice of Electron's ipcMain this module uses, declared structurally so it is testable
 *  without Electron - the same approach as AutoUpdaterLike in updater/index.ts. */
export interface IpcMainLike {
  handle(channel: string, handler: (...args: any[]) => unknown): void;
}

export interface FlagIpcDeps {
  getFlags(): FlagMap;
  /** The opt-in this session resolved with. Reported separately from the flags because no flag
   *  carries it - see FlagState. Constant for the process lifetime, like the flags themselves. */
  getBetaOptIn(): boolean;
  /** Persists the opt-in. MAY THROW - a throw becomes ok:false, which the UI renders. */
  setBeta(on: boolean): void;
}

/** Register the two flag channels. ALWAYS registered, unlike feature handlers: they are how the
 *  opt-in changes, so gating them would let a user switch beta off and then be unable to switch
 *  it back on. */
export function registerFlagIpc(ipc: IpcMainLike, deps: FlagIpcDeps): void {
  ipc.handle('loadkit:flags:get', (): FlagState => ({
    flags: deps.getFlags(),
    betaOptIn: deps.getBetaOptIn(),
  }));
  ipc.handle('loadkit:flags:setBeta', (_e: unknown, on: boolean): SetBetaResult => {
    try {
      deps.setBeta(on);
      return { ok: true };
    } catch (err) {
      // Surfaced, never swallowed: a toggle that looks saved but is not produces bug reports
      // about a state the user was never in.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

/** Register a feature's handler only when its flag is on, so a disabled feature has no handler
 *  to invoke rather than merely no button to press. */
export function gatedHandle(
  ipc: IpcMainLike,
  flags: Record<FlagName, boolean>,
  flag: FlagName,
  channel: string,
  handler: (...args: any[]) => unknown,
): void {
  if (flags[flag]) ipc.handle(channel, handler);
}
