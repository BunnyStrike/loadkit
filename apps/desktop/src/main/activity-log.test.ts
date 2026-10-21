import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createActivityLog } from './activity-log';

const dir = () => mkdtempSync(join(tmpdir(), 'activity-'));
const e = (title: string) => ({ kind: 'fix-applied' as const, gameKey: 'steam:1', title });

describe('activity log', () => {
  it('lists newest first and honours the limit', () => {
    let n = 0;
    const log = createActivityLog(join(dir(), 'a.json'), { now: () => `2026-10-20T00:00:0${n++}Z` });
    log.record(e('one')); log.record(e('two')); log.record(e('three'));
    expect(log.list().map(x => x.title)).toEqual(['three', 'two', 'one']);
    expect(log.list(2).map(x => x.title)).toEqual(['three', 'two']);
    expect(log.list()[0]).toMatchObject({ at: '2026-10-20T00:00:02Z', gameKey: 'steam:1' });
    expect(new Set(log.list().map(x => x.id)).size).toBe(3);
  });

  it('caps at 200 entries, dropping the oldest', () => {
    const log = createActivityLog(join(dir(), 'a.json'), { now: () => '2026-10-20T00:00:00Z' });
    for (let i = 0; i < 205; i++) log.record(e(`t${i}`));
    const all = log.list();
    expect(all).toHaveLength(200);
    expect(all[0].title).toBe('t204');
    expect(all[199].title).toBe('t5');
  });

  it('treats a corrupt file as empty and the next record rewrites a valid one', () => {
    const path = join(dir(), 'a.json');
    writeFileSync(path, '{not json');
    const log = createActivityLog(path);
    expect(log.list()).toEqual([]);
    log.record(e('fresh'));
    expect(JSON.parse(readFileSync(path, 'utf-8'))).toHaveLength(1);
    expect(log.list()[0].title).toBe('fresh');
  });

  it('writes atomically, leaving no temp file behind', () => {
    const d = dir();
    const log = createActivityLog(join(d, 'a.json'));
    log.record(e('x'));
    expect(readdirSync(d)).toEqual(['a.json']);
  });
});

describe('activity log failure cleanup', () => {
  it('leaves no temp file when the rename fails', () => {
    const d = dir();
    const path = join(d, 'a.json');
    mkdirSync(path); // renaming a file over a directory fails
    createActivityLog(path).record(e('x'));
    expect(readdirSync(d)).toEqual(['a.json']);
  });
});
