import { describe, it, expect } from 'vitest';
import { emptyShortcuts, parse, serialize, isValid, findByName, addEntry, removeEntry, keyCI, getCI, strCI } from './vdf';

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

  // isValid already accepts either casing, so every reader has to as well - see keyCI's comment.
  it('isValid accepts a lowercase-keyed entry, which is why reads must be case-insensitive', () => {
    expect(isValid({ shortcuts: [{ appname: 'x', exe: '/x', launchoptions: '' }] })).toBe(true);
  });

  it('keyCI returns the entry\'s ACTUAL key, so a patch can write back through it', () => {
    expect(keyCI({ Icon: 'a' }, 'icon')).toBe('Icon');
    expect(keyCI({ icon: 'a' }, 'Icon')).toBe('icon');
    expect(keyCI({ AppName: 'a' }, 'icon')).toBeUndefined();
  });

  it('getCI / strCI read through either casing', () => {
    expect(getCI({ Exe: '/x' }, 'exe')).toBe('/x');
    expect(getCI({ appid: -5 }, 'AppID')).toBe(-5);
    expect(strCI({ appname: 'Loadkit' }, 'AppName')).toBe('Loadkit');
    expect(strCI({}, 'icon')).toBe(''); // absent flattens to '', never the string "undefined"
    expect(strCI({ icon: null }, 'icon')).toBe('');
  });
});
