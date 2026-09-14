import { softFail } from '@novalite/log';
import { posix, win32 } from 'node:path';
import type { InstalledGame } from '../../shared/types';
// Stable product codes, not account IDs or store entitlement claims. Exact matches only:
// PTR/beta/Classic variants must get their own mapping before being imported.
export const PRODUCTS: Record<string, string> = {
  wow: 'World of Warcraft', wow_classic: 'World of Warcraft Classic', wow_classic_era: 'World of Warcraft Classic Era', d3: 'Diablo III', s2: 'StarCraft II', s1: 'StarCraft',
  hsb: 'Hearthstone', hero: 'Heroes of the Storm', pro: 'Overwatch 2',
  w3: 'Warcraft III: Reforged', osi: 'Diablo II: Resurrected', fenris: 'Diablo IV',
  anbs: 'Diablo Immortal', w1r: 'Warcraft I: Remastered', w2r: 'Warcraft II: Remastered',
};
export interface BattleNetDeps {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  read: (path: string) => Buffer;
  isDirectory: (path: string) => boolean;
  isFile: (path: string) => boolean;
  size: (path: string) => number;
}
const MAX_BYTES = 8 * 1024 * 1024;
/** Bounded protobuf wire reader. Only visits the install/settings/state fields; no account data. */
function fields(data: Buffer): Map<number, (Buffer | number)[]> {
  const out = new Map<number, (Buffer | number)[]>();
  let offset = 0;
  function integer() {
    let value = 0;
    for (let index = 0; index < 10; index++) {
      if (offset >= data.length) throw new Error('Truncated varint');
      const byte = data[offset++];
      value += (byte & 127) * 2 ** (index * 7);
      if (!(byte & 128)) return value;
    }
    throw new Error('Invalid varint');
  }
  while (offset < data.length) {
    const tag = integer(), field = Math.floor(tag / 8), wire = tag % 8;
    if (!Number.isSafeInteger(tag) || field < 1) throw new Error('Invalid tag');
    let value: Buffer | number;
    if (wire === 0) value = integer();
    else {
      const length = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? integer() : -1;
      if (!Number.isSafeInteger(length) || length < 0 || length > data.length - offset) throw new Error('Invalid field length');
      value = data.subarray(offset, offset + length); offset += length;
    }
    const values = out.get(field) ?? [];
    values.push(value); out.set(field, values);
    if (out.size > 1000 || values.length > 10000) throw new Error('Too many fields');
  }
  return out;
}
const bytes = (value: Buffer | number | undefined): Buffer => Buffer.isBuffer(value) ? value : Buffer.alloc(0);
export function parseInstalls(data: Buffer, deps: Pick<BattleNetDeps, 'platform' | 'isDirectory'>): InstalledGame[] {
  if (data.length > MAX_BYTES) return [];
  const path = deps.platform === 'win32' ? win32 : posix;
  try {
    const rows = new Map<string, InstalledGame>();
    for (const raw of fields(data).get(1) ?? []) {
      if (!Buffer.isBuffer(raw)) continue;
      const record = fields(raw);
      const uid = bytes(record.get(2)?.[0]).toString('utf8').toLowerCase();
      if (!Object.hasOwn(PRODUCTS, uid)) continue;
      const settings = fields(bytes(record.get(3)?.[0]));
      const installDir = bytes(settings.get(1)?.[0]).toString('utf8');
      const state = fields(bytes(fields(bytes(record.get(4)?.[0])).get(1)?.[0]));
      // Install records can survive uninstall or describe a download still in progress.
      if (state.get(1)?.[0] !== 1 || !path.isAbsolute(installDir) || installDir.includes('\0') || !deps.isDirectory(installDir)) continue;
      rows.set(uid, { appId: uid, name: PRODUCTS[uid], installDir, store: 'battlenet' });
    }
    return [...rows.values()];
  } catch {
    void softFail('loadkit.battlenet.metadata', () => { throw new Error('Battle.net install metadata could not be read'); }, null);
    return [];
  }
}
export function databasePath(deps: BattleNetDeps): string | undefined {
  if (deps.platform === 'darwin') return '/Users/Shared/Battle.net/Agent/product.db';
  if (deps.platform === 'win32') return win32.join(deps.env.ProgramData ?? deps.env.ALLUSERSPROFILE ?? 'C:\\ProgramData', 'Battle.net', 'Agent', 'product.db');
}
export function scanBattleNet(deps: BattleNetDeps): InstalledGame[] {
  const file = databasePath(deps);
  try {
    if (!file || !deps.isFile(file) || deps.size(file) > MAX_BYTES) return [];
    return parseInstalls(deps.read(file), deps);
  } catch {
    void softFail('loadkit.battlenet.metadata', () => { throw new Error('Battle.net install metadata could not be read'); }, null);
    return [];
  }
}
export function battleNetLauncher(deps: BattleNetDeps): string | undefined {
  const candidates = deps.platform === 'darwin'
    ? ['/Applications/Battle.net.app', posix.join(deps.home, 'Applications/Battle.net.app')]
    : deps.platform === 'win32'
      ? [...new Set([deps.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', deps.env.ProgramFiles ?? 'C:\\Program Files'])].map(root => win32.join(root, 'Battle.net', 'Battle.net.exe')) : [];
  return candidates.find(candidate => deps.platform === 'darwin' ? deps.isFile(posix.join(candidate, 'Contents/MacOS/Battle.net')) : deps.isFile(candidate));
}
export async function openBattleNet(deps: BattleNetDeps, openPath: (path: string) => Promise<string>) {
  const launcher = battleNetLauncher(deps);
  if (!launcher) return { ok: false, reason: 'launcher-missing' };
  try { const error = await openPath(launcher); return error ? { ok: false, reason: 'open-failed' } : { ok: true }; }
  catch { return { ok: false, reason: 'open-failed' }; }
}
