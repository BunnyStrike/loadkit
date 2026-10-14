import type { IpcMain, WebContents } from 'electron';
import { validateLayer } from '../../shared/launch-profile';
import type { LaunchProfileSetResult } from '../../shared/launch-profile-api';
import { epicAppId } from '../epic/provider';
import { LaunchProfileError, type LaunchProfileService } from './service';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const gameIdOk = (store: 'gog' | 'epic', id: unknown): id is string => typeof id === 'string'
  && (store === 'gog' ? /^\d+$/.test(id) : epicAppId.safeParse(id).success && /^[A-Za-z0-9]/.test(id)); // a leading '-' could read as an option
const LAYER_KEYS = ['runner', 'env', 'addArgs', 'removeArgs', 'toggles'] as const;
/** Only used to choose between installations; the service compares it, never opens it. */
const installDirOk = (value: unknown): value is string | undefined => value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 4096);
const storeOf = (value: unknown): value is 'gog' | 'epic' => value === 'gog' || value === 'epic';

/** Only these fixed messages reach the renderer: no paths, journal text or filesystem errors. */
const VIEW_FAILED = 'Launch settings could not be loaded.';
const SAVE_FAILED = 'Launch settings could not be saved.';

export function registerLaunchProfileIpc(ipc: Pick<IpcMain, 'handle'>, service: LaunchProfileService, trusted: (sender: WebContents) => boolean) {
  const guard = (event: { sender: WebContents; senderFrame: unknown }) => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted launch settings request.');
  };
  ipc.handle('loadkit:launchProfile:view', async (event, ...args: unknown[]) => {
    guard(event);
    const [store, gameId, installDir] = args;
    if (args.length < 2 || args.length > 3 || !storeOf(store) || !gameIdOk(store, gameId) || !installDirOk(installDir)) throw new Error('Invalid launch settings request.');
    try { return await service.view(store, gameId, installDir); } catch { throw new Error(VIEW_FAILED); }
  });
  ipc.handle('loadkit:launchProfile:setUser', async (event, ...args: unknown[]): Promise<LaunchProfileSetResult> => {
    guard(event);
    const [store, gameId, layer, options, installDir] = args;
    const optionsOk = options === undefined || options === null
      || (isObject(options) && Object.keys(options).every(key => key === 'allowDowngrade') && (options.allowDowngrade === undefined || typeof options.allowDowngrade === 'boolean'));
    if (args.length < 3 || args.length > 5 || !installDirOk(installDir) || !storeOf(store) || !gameIdOk(store, gameId) || !optionsOk || (layer !== null && !isObject(layer)))
      throw new Error('Invalid launch settings request.');
    // Only known layer fields go further: the renderer cannot smuggle in `source` or `confirmedDowngrade`.
    const picked = layer === null ? null : Object.fromEntries(LAYER_KEYS.filter(key => (layer as Record<string, unknown>)[key] !== undefined)
      .map(key => [key, (layer as Record<string, unknown>)[key]]));
    if (picked !== null) {
      const errors = validateLayer({ ...picked, source: { kind: 'user' } });
      if (errors.length > 0) return { ok: false, code: 'invalid', message: 'Some launch settings are not valid.', errors };
    }
    try {
      const allowDowngrade = isObject(options) && options.allowDowngrade === true;
      return { ok: true, view: await service.setUser(store, gameId, picked as never, allowDowngrade ? { allowDowngrade } : undefined, installDir) };
    } catch (error) {
      if (error instanceof LaunchProfileError) return { ok: false, code: error.code, message: error.message, ...(error.errors ? { errors: error.errors } : {}) };
      return { ok: false, code: 'unavailable', message: SAVE_FAILED };
    }
  });
}
