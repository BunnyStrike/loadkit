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
  return keyCI(obj, key) !== undefined;
}

/** The entry's ACTUAL key for `key`, whatever case it is stored in - or undefined if absent.
 *
 *  Steam (and steam-shortcut-editor, which preserves key case verbatim) has been seen writing
 *  both `Exe`/`AppName`/`Icon` and lowercase `exe`/`appname`/`icon`. isValid above already
 *  accepts either casing, so every READ of an entry field has to as well: an exact-case read of
 *  a lowercase-keyed file returns undefined for everything and the caller silently does nothing.
 *  Patching a field must write back through THIS key, not a fresh `icon`, or an entry stored as
 *  `Icon` ends up carrying both. */
export function keyCI(obj: Record<string, unknown>, key: string): string | undefined {
  return Object.keys(obj ?? {}).find((k) => k.toLowerCase() === key.toLowerCase());
}
export function getCI(obj: Record<string, unknown>, key: string): unknown {
  const k = keyCI(obj, key);
  return k === undefined ? undefined : obj[k];
}
/** getCI as a string, with absent/null flattened to '' so callers can compare and trim. */
export function strCI(obj: Record<string, unknown>, key: string): string {
  const v = getCI(obj, key);
  return v == null ? '' : String(v);
}
/** What else must match besides the name for an entry to be the one meant: its launch options and/or its Exe (quotes ignored). */
export interface TileMatch {
  launchOptions?: string;
  exe?: string;
}
const unquoted = (exe: string) => exe.trim().replace(/^"([\s\S]*)"$/, '$1');
const matches = (e: ShortcutEntry, name: string, m?: TileMatch) =>
  e.AppName === name &&
  (m?.launchOptions === undefined || strCI(e, 'LaunchOptions') === m.launchOptions) &&
  (m?.exe === undefined || unquoted(strCI(e, 'Exe')) === unquoted(m.exe));
/** The first entry with this name; with `match`, only one that also matches it. */
export function findByName(obj: ShortcutsObject, name: string, match?: TileMatch): number {
  return obj.shortcuts.findIndex((e) => matches(e, name, match));
}
export function addEntry(obj: ShortcutsObject, entry: ShortcutEntry): ShortcutsObject {
  if (findByName(obj, entry.AppName) !== -1) return obj;
  return { shortcuts: [...obj.shortcuts, entry] };
}
/** Every entry with this name goes; with `match`, only those that also match it. */
export function removeEntry(obj: ShortcutsObject, name: string, match?: TileMatch): ShortcutsObject {
  return { shortcuts: obj.shortcuts.filter((e) => !matches(e, name, match)) };
}
