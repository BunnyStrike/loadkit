import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeveloperStore, readDeveloperFileSync, toolsOff } from './store';

describe('developer store', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'loadkit-developer-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const file = () => join(dir, 'loadkit', 'developer.json');
  const plant = (text: string) => { mkdirSync(join(dir, 'loadkit'), { recursive: true }); writeFileSync(file(), text); };

  it('returns defaults when the file is missing', () => {
    expect(createDeveloperStore(dir).read()).toEqual({ unlocked: false, devtools: false, history: [], tools: toolsOff() });
  });

  it('returns defaults when the file is corrupt or the wrong shape', () => {
    plant('{not json');
    expect(createDeveloperStore(dir).read()).toEqual({ unlocked: false, devtools: false, history: [], tools: toolsOff() });
    plant(JSON.stringify({ unlocked: 'yes', devtools: 3, history: 'x', relaunchKeepUntil: 'soon' }));
    expect(createDeveloperStore(dir).read()).toEqual({ unlocked: false, devtools: false, history: [], tools: toolsOff() });
  });

  it('write merges a patch into what is stored', () => {
    const store = createDeveloperStore(dir);
    store.write({ unlocked: true });
    store.write({ devtools: true, relaunchKeepUntil: 5 });
    expect(store.read()).toEqual({ unlocked: true, devtools: true, relaunchKeepUntil: 5, history: [], tools: toolsOff() });
    expect(JSON.parse(readFileSync(file(), 'utf8')).unlocked).toBe(true);
  });

  it('keeps history newest first, capped at 50', () => {
    const store = createDeveloperStore(dir);
    for (let i = 0; i < 60; i++) store.appendHistory({ at: i, event: 'on' });
    const h = store.read().history;
    expect(h).toHaveLength(50);
    expect(h[0]!.at).toBe(59);
    expect(h[49]!.at).toBe(10);
  });

  it('never throws when the disk refuses a write', () => {
    const store = createDeveloperStore(dir, {
      readFileSync, mkdirSync, writeFileSync: () => { throw new Error('EROFS'); },
    });
    expect(() => store.write({ unlocked: true })).not.toThrow();
    expect(() => store.appendHistory({ at: 1, event: 'off' })).not.toThrow();
  });

  it('readDeveloperFileSync reads the same file', () => {
    createDeveloperStore(dir).write({ unlocked: true });
    expect(readDeveloperFileSync(dir).unlocked).toBe(true);
    expect(readDeveloperFileSync(join(dir, 'nope')).unlocked).toBe(false);
  });
});
