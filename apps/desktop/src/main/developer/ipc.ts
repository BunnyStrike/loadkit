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
  ipc.handle('loadkit:developer:extend', async () => (linux ? deps.service.extend() : { ok: false, error: UNSUPPORTED_REASON }));
}
