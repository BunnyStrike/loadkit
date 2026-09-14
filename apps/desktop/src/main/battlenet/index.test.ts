// @vitest-environment node
import { it, expect, vi } from 'vitest';
import { parseInstalls, databasePath, scanBattleNet, battleNetLauncher, openBattleNet, type BattleNetDeps } from './index';
function varint(value: number) { const result = []; do { const byte = value & 127; value = Math.floor(value / 128); result.push(byte | (value ? 128 : 0)); } while (value); return Buffer.from(result); }
function field(id: number, data: string | Buffer) { const value = typeof data === 'string' ? Buffer.from(data) : data; return Buffer.concat([varint(id * 8 + 2), varint(value.length), value]); }
function install(code = 'fenris', path = '/Games/Diablo IV', installed = true, uid = 'fenris') {
  return field(1, Buffer.concat([field(1, uid), field(2, code), field(3, field(1, path)), field(4, field(1, Buffer.from([8, installed ? 1 : 0])))]));
}
const deps = (platform: NodeJS.Platform = 'darwin'): BattleNetDeps => ({ platform, home: '/Users/test', env: {}, read: () => install(), isDirectory: () => true, isFile: () => true, size: () => 100 });
it('reads only installed products and keeps product codes distinct from launcher family/UID', () => {
  const data = Buffer.concat([install(), install('d3', '/Games/Diablo III', true, 'diablo3'), install('agent'), install('wow_beta'), install('wow', '/Games/WoW', false)]);
  expect(parseInstalls(data, deps()).map(game => [game.appId, game.name, game.store])).toEqual([['fenris','Diablo IV','battlenet'],['d3','Diablo III','battlenet']]);
});
it('rejects stale, relative, truncated and oversized records without losing another store', () => {
  expect(parseInstalls(install(), { ...deps(), isDirectory: () => false })).toEqual([]);
  expect(parseInstalls(install('wow', '../Games'), deps())).toEqual([]);
  expect(parseInstalls(Buffer.from([10, 255, 255]), deps())).toEqual([]);
  expect(parseInstalls(Buffer.alloc(8 * 1024 * 1024 + 1), deps())).toEqual([]);
  expect(scanBattleNet({ ...deps(), read: () => { throw new Error('unavailable'); } })).toEqual([]);
});
it('uses native Mac and Windows database paths and never scans Wine prefixes implicitly', () => {
  expect(databasePath(deps())).toBe('/Users/Shared/Battle.net/Agent/product.db');
  expect(databasePath({ ...deps('win32'), env: { ProgramData: 'D:\\Shared' } })).toBe('D:\\Shared\\Battle.net\\Agent\\product.db');
  expect(parseInstalls(install('wow', 'D:\\Games\\WoW'), deps('win32'))).toHaveLength(1);
  const read = vi.fn();
  expect(scanBattleNet({ ...deps('linux'), read })).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});
it('refuses a file exceeding the read budget before opening it', () => {
  const read = vi.fn();
  expect(scanBattleNet({ ...deps(), size: () => 9 * 1024 * 1024, read })).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});
it('opens only a discovered native launcher and reports missing/error cases', async () => {
  expect(battleNetLauncher(deps())).toBe('/Applications/Battle.net.app');
  expect(battleNetLauncher(deps('win32'))).toBe('C:\\Program Files (x86)\\Battle.net\\Battle.net.exe');
  const open = vi.fn(async () => '');
  expect(await openBattleNet(deps(), open)).toEqual({ ok: true });
  expect(open).toHaveBeenCalledWith('/Applications/Battle.net.app');
  open.mockClear();
  expect((await openBattleNet({ ...deps(), isFile: () => false }, open)).ok).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect((await openBattleNet(deps(), async () => 'no handler')).ok).toBe(false);
});
