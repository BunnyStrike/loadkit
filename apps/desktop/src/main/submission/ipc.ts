import type { IpcMainLike } from '../flags/ipc';
import type { TipContext, TipDraft, TipResult } from '../../shared/submission';

export interface SubmissionIpcDeps {
  ipcMain: IpcMainLike;
  /** Machine/session snapshot - NOT scoped to a particular game, since this channel takes no
   *  game argument (see submission.ts: the five context fields are fixed, and there is no per-
   *  game slot in TipContext for "which store this game came from"). `null` means main could not
   *  resolve it (e.g. platform detection threw) - the panel shows no disclosure values rather
   *  than fabricating placeholders. */
  context(): TipContext | null;
  reporter: { send(draft: TipDraft, context: TipContext | null): Promise<TipResult> };
}

/** Two channels, both invoke/handle - mirrors telemetry/ipc.ts's registration idiom (structural
 *  IpcMainLike, not electron's own IpcMain, so this is testable without Electron). The renderer
 *  never holds the endpoint or does the fetch itself: the reporter lives in main, like the
 *  telemetry one. */
export function registerSubmissionIpc(d: SubmissionIpcDeps): void {
  d.ipcMain.handle('loadkit:submission:context', (): TipContext | null => d.context());
  d.ipcMain.handle('loadkit:submission:send', async (_e: unknown, draft: TipDraft): Promise<TipResult> => {
    // Cheap guard in main as well as the form: an empty tip is a wasted round trip and a row the
    // operator has to open just to discover it says nothing.
    if (!draft?.body || draft.body.trim().length === 0) return { ok: false, error: 'empty' };
    return d.reporter.send(draft, d.context());
  });
}
