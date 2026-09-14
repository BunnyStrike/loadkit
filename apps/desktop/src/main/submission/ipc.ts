import type { IpcMainLike } from '../flags/ipc';
import { LAUNCHERS, type TipContext, type TipDraft, type TipResult } from '../../shared/submission';

export interface SubmissionIpcDeps {
  ipcMain: IpcMainLike;
  /** Builds the observed snapshot for ONE game. `launcher` is the store the game was discovered
   *  under, already validated against LAUNCHERS by the handlers below - `null` when the renderer
   *  named none or named one this build does not know. `null` RETURN means main could not
   *  resolve the snapshot at all (e.g. platform detection threw) - the panel then shows no
   *  disclosure values rather than fabricating placeholders. */
  context(launcher: string | null): TipContext | null;
  reporter: { send(draft: TipDraft, context: TipContext | null): Promise<TipResult> };
}

/** The renderer supplies the launcher (it holds the LibraryGame; main does not know which game
 *  the panel is open on), so main must not pass that string through: the reporter stamps every
 *  desktop POST `contextSource: 'observed'`, and "observed" is only honest if every value in the
 *  context came from main's OWN closed enum. A string main did not recognise becomes null, and
 *  the context builder names it 'unknown' - never the renderer's word. */
function launcherOf(v: unknown): string | null {
  return typeof v === 'string' && (LAUNCHERS as readonly string[]).includes(v) ? v : null;
}

/** Two channels, both invoke/handle - mirrors telemetry/ipc.ts's registration idiom (structural
 *  IpcMainLike, not electron's own IpcMain, so this is testable without Electron). The renderer
 *  never holds the endpoint or does the fetch itself: the reporter lives in main, like the
 *  telemetry one. */
export function registerSubmissionIpc(d: SubmissionIpcDeps): void {
  // RESOLVED ONCE, then reused by the send. The panel's whole claim is that its disclosure block
  // and the payload are the same thing: it shows the context returned by the channel below and
  // says "From this machine: ...". `send` used to call d.context() again, so anything that
  // changed in between - and `presentation` changes the moment the user switches between Game
  // Mode and the desktop window - produced a row whose context disagreed with what was on screen
  // when they pressed Send. Reusing the disclosed snapshot makes them the same value by
  // construction, which is stronger than making them agree most of the time.
  //
  // This is still MAIN's OWN value, never the renderer's word: it is minted by d.context() from
  // main's closed enums, only ever cached here, and never accepted over the wire. That is the
  // property the `observed` contextSource depends on, and it is unchanged.
  //
  // One entry, keyed by launcher, overwritten on every context() call. Panels open one at a time
  // and each one calls context() on mount, so the entry is always the one the visible panel was
  // shown; a send for a launcher that never asked (no real caller does) resolves fresh.
  let disclosed: { launcher: string | null; context: TipContext | null } | null = null;

  d.ipcMain.handle('loadkit:submission:context', (_e: unknown, launcher: unknown): TipContext | null => {
    const l = launcherOf(launcher);
    const context = d.context(l);
    disclosed = { launcher: l, context };
    return context;
  });
  // BOTH handlers take the launcher. `send` does not trust the renderer's copy of the context, so
  // validating the launcher only on the context channel would silently drop it from the row that
  // actually gets written.
  d.ipcMain.handle('loadkit:submission:send', async (_e: unknown, draft: TipDraft, launcher: unknown): Promise<TipResult> => {
    // Cheap guard in main as well as the form: an empty tip is a wasted round trip and a row the
    // operator has to open just to discover it says nothing.
    if (!draft?.body || draft.body.trim().length === 0) return { ok: false, error: 'empty' };
    const l = launcherOf(launcher);
    const context = disclosed && disclosed.launcher === l ? disclosed.context : d.context(l);
    return d.reporter.send(draft, context);
  });
}
