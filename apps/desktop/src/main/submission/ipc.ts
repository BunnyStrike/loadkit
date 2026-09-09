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
  d.ipcMain.handle('loadkit:submission:context', (_e: unknown, launcher: unknown): TipContext | null =>
    d.context(launcherOf(launcher)));
  // BOTH handlers take the launcher. `send` re-resolves the context rather than trusting the
  // snapshot the panel showed, so validating it only on the context channel would silently drop
  // it from the row that actually gets written.
  d.ipcMain.handle('loadkit:submission:send', async (_e: unknown, draft: TipDraft, launcher: unknown): Promise<TipResult> => {
    // Cheap guard in main as well as the form: an empty tip is a wasted round trip and a row the
    // operator has to open just to discover it says nothing.
    if (!draft?.body || draft.body.trim().length === 0) return { ok: false, error: 'empty' };
    return d.reporter.send(draft, d.context(launcherOf(launcher)));
  });
}
