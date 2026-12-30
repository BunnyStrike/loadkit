import type { IpcMain } from 'electron';
import type { PlatformInfo } from '../../shared/types';
import type { DeveloperService } from './service';
import { UNSUPPORTED_REASON, unavailableStatus } from './service';
import { ENGINE_NOTE } from './tools/recent-logs';
import type { DeveloperTools } from './tools/service';

export interface DeveloperIpcDeps {
  service: DeveloperService;
  platform: PlatformInfo;
  /** The per-tool switches. Every channel below checks the switch again in main. */
  tools?: DeveloperTools;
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

  // The developer tools (LOAD-171). Arguments are checked in the tools service; none is a path.
  const tools = linux ? deps.tools : undefined;
  const off = { ok: false, error: UNSUPPORTED_REASON } as const;
  ipc.handle('loadkit:developer:setTool', async (_e, tool: unknown, on: unknown) => (tools ? tools.setTool(tool, on) : off));
  ipc.handle('loadkit:developer:getLogs', () => (tools ? tools.getLogs() : { lines: [], engineNote: ENGINE_NOTE }));
  ipc.handle('loadkit:developer:exportLogs', () => (tools ? tools.exportLogs() : off));
  ipc.handle('loadkit:developer:runDoctor', async () => (tools ? tools.runDoctor() : null));
  ipc.handle('loadkit:developer:rescanInbox', async () => (tools ? tools.rescanInbox() : off));
  ipc.handle('loadkit:developer:removePushed', async (_e, kind: unknown, name: unknown) => (tools ? tools.removePushed(kind, name) : off));
  ipc.handle('loadkit:developer:playPushedGame', async (_e, id: unknown) => (tools ? tools.playGame(id) : off));
  ipc.handle('loadkit:developer:stopPushedGame', async (_e, id: unknown) => (tools ? tools.stopGame(id) : off));
  ipc.handle('loadkit:developer:followTrack', async (_e, id: unknown, track: unknown) => (tools ? tools.followTrack(id, track) : off));
  ipc.handle('loadkit:developer:removePushedGame', async (_e, id: unknown) => (tools ? tools.removeGame(id) : off));
  ipc.handle('loadkit:developer:runBuild', async (_e, name: unknown) => (tools ? tools.runBuild(name) : off));
  ipc.handle('loadkit:developer:rotateAgentToken', async () => (tools ? tools.rotateAgentToken() : off));
}
