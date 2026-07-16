import { describe, it, expect } from 'vitest';
import { emptyShortcuts, parse, serialize, isValid, findByName, addEntry, removeEntry } from './vdf';

const entry = (name: string) => ({ AppName: name, Exe: '/usr/bin/flatpak', LaunchOptions: `run ${name}`, appid: 1 });

describe('vdf', () => {
  it('round-trips through serialize/parse', () => {
    const obj = addEntry(emptyShortcuts(), entry('Netflix'));
    const back = parse(serialize(obj));
    expect(back.shortcuts.map((s) => s.AppName)).toEqual(['Netflix']);
  });
  it('addEntry dedupes by exact AppName (idempotent)', () => {
    let obj = addEntry(emptyShortcuts(), entry('Netflix'));
    obj = addEntry(obj, entry('Netflix'));
    expect(obj.shortcuts).toHaveLength(1);
  });
  it('findByName returns index or -1', () => {
    const obj = addEntry(emptyShortcuts(), entry('Netflix'));
    expect(findByName(obj, 'Netflix')).toBe(0);
    expect(findByName(obj, 'Hulu')).toBe(-1);
  });
  it('removeEntry splices by name', () => {
    let obj = addEntry(addEntry(emptyShortcuts(), entry('Netflix')), entry('Hulu'));
    obj = removeEntry(obj, 'Netflix');
    expect(obj.shortcuts.map((s) => s.AppName)).toEqual(['Hulu']);
  });
  it('isValid rejects non-array / missing required fields', () => {
    expect(isValid({ shortcuts: [] })).toBe(true);
    expect(isValid({ shortcuts: [{ AppName: 'x' }] })).toBe(false); // missing Exe/LaunchOptions
    expect(isValid({})).toBe(false);
  });
});
