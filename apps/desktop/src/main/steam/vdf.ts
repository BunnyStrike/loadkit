import { parseBuffer, writeBuffer } from 'steam-shortcut-editor';

export type ShortcutEntry = Record<string, unknown> & {
  AppName: string;
  Exe: string;
  LaunchOptions: string;
  appid?: number;
};
export type ShortcutsObject = { shortcuts: ShortcutEntry[] };

export function emptyShortcuts(): ShortcutsObject {
  return { shortcuts: [] };
}
export function parse(buf: Buffer): ShortcutsObject {
  const obj = parseBuffer(buf, {
    autoConvertArrays: true,
    autoConvertBooleans: true,
    dateProperties: ['LastPlayTime'],
  });
  const shortcuts = Array.isArray(obj?.shortcuts) ? (obj.shortcuts as ShortcutEntry[]) : [];
  return { shortcuts };
}
export function serialize(obj: ShortcutsObject): Buffer {
  return writeBuffer(obj);
}
export function isValid(obj: unknown): obj is ShortcutsObject {
  const o = obj as ShortcutsObject;
  if (!o || !Array.isArray(o.shortcuts)) return false;
  return o.shortcuts.every((e) => hasKeyCI(e, 'AppName') && hasKeyCI(e, 'Exe') && hasKeyCI(e, 'LaunchOptions'));
}
function hasKeyCI(obj: Record<string, unknown>, key: string): boolean {
  return Object.keys(obj ?? {}).some((k) => k.toLowerCase() === key.toLowerCase());
}
export function findByName(obj: ShortcutsObject, name: string): number {
  return obj.shortcuts.findIndex((e) => e.AppName === name);
}
export function addEntry(obj: ShortcutsObject, entry: ShortcutEntry): ShortcutsObject {
  if (findByName(obj, entry.AppName) !== -1) return obj;
  return { shortcuts: [...obj.shortcuts, entry] };
}
export function removeEntry(obj: ShortcutsObject, name: string): ShortcutsObject {
  return { shortcuts: obj.shortcuts.filter((e) => e.AppName !== name) };
}
