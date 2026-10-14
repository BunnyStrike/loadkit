import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { BackendCommandError, runBackendCommand } from '../game-install/backend-process';
import { epicId, type EpicCredentials } from './provider';
import { isVerifySuccess, launchParametersSchema, legendaryArgs, legendaryInfoSchema, LEGENDARY_CONFIG_INI,
  parseLegendaryProgress, parseSaveStatus, readRotatedSession, sessionFile } from './legendary-contract';

type Code = 'backend' | 'failed' | 'cancelled' | 'timeout' | 'output' | 'credentials' | 'storage' | 'verify';
const MESSAGES: Record<Code, string> = {
  backend: "Loadkit's Epic component is damaged. Reinstall it from Settings.",
  failed: 'The Epic operation did not finish. Your files are kept.',
  cancelled: 'The Epic operation was stopped. Your files are kept.',
  timeout: 'Epic stopped responding. Try again.',
  output: 'Epic returned unexpected information.',
  credentials: 'Could not save the Epic session. Reconnect Epic before trying again.',
  storage: 'Could not prepare secure storage for Epic.',
  verify: 'Some game files are damaged or missing. Use Repair to fix them.',
};
export class LegendaryError extends Error {
  constructor(public code: Code) { super(MESSAGES[code]); this.name = 'LegendaryError'; }
}
const DEFAULT_PYTHON = '/usr/bin/python3';
const LONG = 24 * 60 * 60_000, SHORT = 120_000;

export function createLegendaryBackend(d: { backend: { path: string; sha256: string; revision: string };
  python?: string; stateRoot: string; run?: typeof runBackendCommand }) {
  const python = d.python ?? DEFAULT_PYTHON, run = d.run ?? runBackendCommand;
  async function verifyBackend() {
    if (!isAbsolute(d.backend.path) || !/^[a-f0-9]{64}$/.test(d.backend.sha256)) throw new LegendaryError('backend');
    const digest = createHash('sha256');
    try { for await (const chunk of createReadStream(d.backend.path)) digest.update(chunk); } catch { throw new LegendaryError('backend'); }
    if (digest.digest('hex') !== d.backend.sha256) throw new LegendaryError('backend');
  }
  async function invoke(args: string[], o: LegendaryOptions, opts: { capture: boolean; timeoutMs: number; line?: (l: string) => void }) {
    const accountId = o.lease.credentials.userId;
    if (!isAbsolute(d.stateRoot) || !epicId.safeParse(accountId).success) throw new LegendaryError('storage');
    await verifyBackend();
    const root = join(d.stateRoot, accountId), lock = join(root, 'backend.lock'), session = join(root, 'user.json');
    let locked = false;
    try {
      await mkdir(root, { recursive: true, mode: 0o700 }); await chmod(root, 0o700);
      await writeFile(join(root, 'config.ini'), LEGENDARY_CONFIG_INI, { mode: 0o600, flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      await writeFile(lock, '', { mode: 0o600, flag: 'wx' }); locked = true;
      await rm(session, { force: true });
      await writeFile(session, sessionFile(o.lease.credentials, o.lease.displayName), { mode: 0o600, flag: 'wx' });
    } catch (error) { if (locked) { await rm(session, { force: true }).catch(() => undefined); await rm(lock, { force: true }).catch(() => undefined); } throw error instanceof LegendaryError ? error : new LegendaryError('storage'); }
    const env: NodeJS.ProcessEnv = { LEGENDARY_CONFIG_PATH: root, PYTHONUNBUFFERED: '1' };
    for (const key of ['HOME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR']) if (process.env[key]) env[key] = process.env[key];
    try {
      return await run({ executable: python, args: [...(python === DEFAULT_PYTHON ? ['-I'] : []), d.backend.path, ...args],
        env, signal: o.signal, timeoutMs: opts.timeoutMs, capture: opts.capture, line: opts.line });
    } catch (error) {
      throw error instanceof BackendCommandError ? new LegendaryError(error.code === 'storage' ? 'storage' : error.code) : new LegendaryError('failed');
    } finally {
      try {
        const next = readRotatedSession(await readFile(session, 'utf8'), accountId);
        const c = o.lease.credentials;
        if (next.refreshToken !== c.refreshToken || next.accessToken !== c.accessToken) await o.lease.saveCredentials(next);
      } catch (error) {
        // Unchanged-and-unreadable only happens if Legendary never started; anything else is a lost rotation.
        const untouched = await readFile(session, 'utf8').then(raw => raw === sessionFile(o.lease.credentials, o.lease.displayName)).catch(() => false);
        if (!untouched) { await rm(session, { force: true }).catch(() => undefined); await rm(lock, { force: true }).catch(() => undefined); throw new LegendaryError('credentials'); }
      }
      try { await rm(session, { force: true }); await rm(lock, { force: true }); } catch { throw new LegendaryError('storage'); }
    }
  }
  const json = <T>(raw: string, schema: { parse(v: unknown): T }) => { try { return schema.parse(JSON.parse(raw)); } catch { throw new LegendaryError('output'); } };
  return {
    info: async (app: string, o: LegendaryOptions) => json(await invoke(legendaryArgs.info(app), o, { capture: true, timeoutMs: SHORT }), legendaryInfoSchema),
    install: async (app: string, libraryRoot: string, folder: string, o: LegendaryOptions) => { await invoke(legendaryArgs.install(app, libraryRoot, folder), o,
      { capture: false, timeoutMs: LONG, line: l => { const p = parseLegendaryProgress(l); if (p) o.progress?.(p); } }); },
    update: async (app: string, o: LegendaryOptions) => { await invoke(legendaryArgs.update(app), o,
      { capture: false, timeoutMs: LONG, line: l => { const p = parseLegendaryProgress(l); if (p) o.progress?.(p); } }); },
    importGame: async (app: string, installDir: string, o: LegendaryOptions) => { await invoke(legendaryArgs.importGame(app, installDir), o, { capture: false, timeoutMs: SHORT }); },
    verify: async (app: string, o: LegendaryOptions) => {
      let ok = false;
      await invoke(legendaryArgs.verify(app), o, { capture: false, timeoutMs: LONG, line: l => { if (isVerifySuccess(l)) ok = true; } });
      if (!ok) throw new LegendaryError('verify');
    },
    repair: async (app: string, o: LegendaryOptions) => { await invoke(legendaryArgs.repair(app), o,
      { capture: false, timeoutMs: LONG, line: l => { const p = parseLegendaryProgress(l); if (p) o.progress?.(p); } }); },
    repairAndUpdate: async (app: string, o: LegendaryOptions) => { await invoke(legendaryArgs.repairAndUpdate(app), o,
      { capture: false, timeoutMs: LONG, line: l => { const p = parseLegendaryProgress(l); if (p) o.progress?.(p); } }); },
    uninstallKeepFiles: async (app: string, o: LegendaryOptions) => { await invoke(legendaryArgs.uninstallKeepFiles(app), o, { capture: false, timeoutMs: SHORT }); },
    launchParams: async (app: string, offline: boolean, o: LegendaryOptions) =>
      json(await invoke(legendaryArgs.launchParams(app, offline), o, { capture: true, timeoutMs: SHORT }), launchParametersSchema),
    syncSaves: async (app: string, savePath: string, mode: 'report' | 'download' | 'upload' | 'force-upload', o: LegendaryOptions) => {
      let status = 'unknown' as 'same' | 'remote-newer' | 'local-newer' | 'none' | 'unknown';
      await invoke(legendaryArgs.syncSaves(app, savePath, mode), o, { capture: false, timeoutMs: LONG,
        line: l => { const s = parseSaveStatus(l); if (s) status = s; } });
      return status;
    },
    async installedRecord(accountId: string, app: string) {
      if (!epicId.safeParse(accountId).success) return null;
      try {
        const raw = await readFile(join(d.stateRoot, accountId, 'installed.json'), 'utf8');
        if (raw.length > 8 * 1024 * 1024) return null;
        const record = (JSON.parse(raw) as Record<string, unknown>)[app] as Record<string, unknown> | undefined;
        if (!record || typeof record.install_path !== 'string' || typeof record.executable !== 'string'
          || typeof record.version !== 'string' || typeof record.platform !== 'string') return null;
        return { install_path: record.install_path, executable: record.executable, version: record.version, platform: record.platform };
      } catch { return null; }
    },
    async sweep() {
      if (!isAbsolute(d.stateRoot)) return;
      for (const name of await readdir(d.stateRoot).catch(() => [] as string[]))
        if (epicId.safeParse(name).success) { await rm(join(d.stateRoot, name, 'user.json'), { force: true }); await rm(join(d.stateRoot, name, 'backend.lock'), { force: true }); }
    },
  };
}
export type LegendaryBackend = ReturnType<typeof createLegendaryBackend>;
export interface LegendaryLease { credentials: EpicCredentials; displayName: string; saveCredentials(credentials: EpicCredentials): Promise<void> }
export interface LegendaryOptions { lease: LegendaryLease; signal: AbortSignal; progress?: (v: { writtenBytes: number; totalBytes: number }) => void }
