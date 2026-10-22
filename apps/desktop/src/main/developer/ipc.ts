import type { IpcMain } from 'electron';
import type { PlatformInfo } from '../../shared/types';
import type { DeveloperService } from './service';
import { UNSUPPORTED_REASON, unavailableStatus } from './service';

export interface DeveloperIpcDeps {
  service: DeveloperService;
  platform: PlatformInfo;
}

/** Registers the developer channels. `ipc` must be the renderer-boundary adapter so only the
 *  trusted main-window document can call them. Off Linux every channel is inert: the status says
 *  unavailable and nothing reaches the service. Pushes (`loadkit:developer:changed`) are wired by
 *  the caller through `service.onChanged`. */
export function registerDeveloperIpc(ipc: Pick<IpcMain, 'handle'>, deps: DeveloperIpcDeps): void {
  const linux = deps.platform.os === 'linux';
  ipc.handle('loadkit:developer:getStatus', () => (linux ? deps.service.getStatus() : unavailableStatus(UNSUPPORTED_REASON)));
  ipc.handle('loadkit:developer:unlock', async () => { if (linux) await deps.service.unlock(); });
  ipc.handle('loadkit:developer:hide', async () => { if (linux) await deps.service.hide(); });
  // Both take no renderer-supplied number: the duration is fixed in the service (60 minutes).
  ipc.handle('loadkit:developer:setAccess', async (_e, on: unknown) => {
    if (!linux) return { ok: false, error: UNSUPPORTED_REASON };
    if (typeof on !== 'boolean') return { ok: false, error: 'Invalid request' };
    return deps.service.setAccess(on);
  });
  // DevTools relaunches Loadkit; the unit and its end time are kept (see ssh-server adoptOrCleanup).
  ipc.handle('loadkit:developer:setDevtools', async (_e, on: unknown) => {
    if (!linux) return { ok: false, error: UNSUPPORTED_REASON };
    if (typeof on !== 'boolean') return { ok: false, error: 'Invalid request' };
    return deps.service.setDevtools(on);
  });
  ipc.handle('loadkit:developer:extend', async () => (linux ? deps.service.extend() : { ok: false, error: UNSUPPORTED_REASON }));
  // Keys. Nothing here takes a path, a key line or a duration from the renderer: a key only ever
  // arrives through the pairing page (and is saved after the on-device confirmation), or is picked
  // by fingerprint from the person's own ~/.ssh/authorized_keys.
  ipc.handle('loadkit:developer:startPairing', async () => (linux ? deps.service.startPairing() : { ok: false, error: UNSUPPORTED_REASON }));
  ipc.handle('loadkit:developer:stopPairing', () => { if (linux) deps.service.stopPairing(); });
  ipc.handle('loadkit:developer:confirmPairedKey', async (_e, accept: unknown) => {
    if (!linux) return { ok: false, error: UNSUPPORTED_REASON };
    if (typeof accept !== 'boolean') return { ok: false, error: 'Invalid request' };
    return deps.service.confirmPairedKey(accept);
  });
  ipc.handle('loadkit:developer:removeKey', async (_e, fingerprint: unknown) => {
    if (!linux) return { ok: false, error: UNSUPPORTED_REASON };
    if (typeof fingerprint !== 'string') return { ok: false, error: 'Invalid request' };
    return deps.service.removeKey(fingerprint);
  });
  ipc.handle('loadkit:developer:listExistingKeys', () => (linux ? deps.service.listExistingKeys() : []));
  ipc.handle('loadkit:developer:clearLogs', async () => (linux ? deps.service.clearLogs() : { ok: false, error: UNSUPPORTED_REASON }));
  ipc.handle('loadkit:developer:addExistingKey', async (_e, fingerprint: unknown) => {
    if (!linux) return { ok: false, error: UNSUPPORTED_REASON };
    if (typeof fingerprint !== 'string') return { ok: false, error: 'Invalid request' };
    return deps.service.addExistingKey(fingerprint);
  });
}
