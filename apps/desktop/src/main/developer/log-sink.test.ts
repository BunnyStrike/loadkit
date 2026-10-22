import { describe, it, expect, vi } from 'vitest';
import { createLogSink, LOG_MAX_BYTES, logScriptContent, type LogFs } from './log-sink';

function memFs() {
  const files = new Map<string, string>();
  const modes = new Map<string, number>();
  const dirs = new Map<string, number>();
  const fs: LogFs = {
    mkdirSync: ((p: string, o?: { mode?: number }) => { dirs.set(p, o?.mode ?? 0o777); }) as never,
    chmodSync: (p, m) => { if (files.has(p)) modes.set(p, m); else dirs.set(p, m); },
    appendFileSync: (p, d, o) => { files.set(p, (files.get(p) ?? '') + d); if (!modes.has(p)) modes.set(p, o?.mode ?? 0o666); },
    statSync: ((p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { size: Buffer.byteLength(files.get(p)!) }; }) as never,
    renameSync: (a, b) => { files.set(b, files.get(a)!); modes.set(b, modes.get(a)!); files.delete(a); modes.delete(a); },
    rmSync: (p) => { files.delete(p); modes.delete(p); },
  };
  return { fs, files, modes, dirs };
}
const mk = (over: Partial<LogFs> = {}) => {
  const m = memFs();
  const warn = vi.fn();
  const sink = createLogSink('/ud/logs', { ...m.fs, ...over }, () => new Date('2026-10-22T10:00:00.000Z'), warn);
  return { ...m, sink, warn };
};

describe('log sink', () => {
  it('writes nothing while disabled', () => {
    const h = mk();
    h.sink.write({ event: 'x' });
    expect(h.files.size).toBe(0);
    expect(h.dirs.size).toBe(0);
  });

  it('writes JSON lines with a timestamp while enabled, 0700 dir and 0600 file', () => {
    const h = mk();
    h.sink.enable();
    h.sink.write({ event: 'a', level: 'info' });
    h.sink.write({ message: 'b' });
    const lines = h.files.get('/ud/logs/loadkit.log')!.trim().split('\n').map(l => JSON.parse(l));
    expect(lines).toEqual([{ t: '2026-10-22T10:00:00.000Z', event: 'a', level: 'info' }, { t: '2026-10-22T10:00:00.000Z', message: 'b' }]);
    expect(h.dirs.get('/ud/logs')).toBe(0o700);
    expect(h.modes.get('/ud/logs/loadkit.log')).toBe(0o600);
  });

  it('stops writing after disable', () => {
    const h = mk();
    h.sink.enable(); h.sink.write({ n: 1 }); h.sink.disable(); h.sink.write({ n: 2 });
    expect(h.files.get('/ud/logs/loadkit.log')!.trim().split('\n')).toHaveLength(1);
  });

  it('rotates at 5 MB keeping exactly loadkit.log and loadkit.log.1', () => {
    const h = mk();
    h.sink.enable();
    const big = 'x'.repeat(1_000_000);
    for (let i = 0; i < 14; i++) h.sink.write({ i, big });
    expect([...h.files.keys()].sort()).toEqual(['/ud/logs/loadkit.log', '/ud/logs/loadkit.log.1']);
    for (const f of h.files.values()) expect(Buffer.byteLength(f)).toBeLessThanOrEqual(LOG_MAX_BYTES);
    expect(h.modes.get('/ud/logs/loadkit.log.1')).toBe(0o600);
    const newest = JSON.parse(h.files.get('/ud/logs/loadkit.log')!.trim().split('\n').pop()!);
    expect(newest.i).toBe(13);
  });

  it('picks up the existing file size on enable', () => {
    const h = mk();
    h.files.set('/ud/logs/loadkit.log', 'y'.repeat(LOG_MAX_BYTES - 10));
    h.sink.enable();
    h.sink.write({ event: 'z' });
    expect(h.files.get('/ud/logs/loadkit.log.1')).toBe('y'.repeat(LOG_MAX_BYTES - 10));
    expect(h.files.get('/ud/logs/loadkit.log')).toContain('"event":"z"');
  });

  it('clear deletes both files, enabled or not', () => {
    const h = mk();
    h.sink.enable();
    h.files.set('/ud/logs/loadkit.log.1', 'old');
    h.sink.write({ a: 1 });
    expect(h.sink.clear()).toBe(true);
    expect(h.files.size).toBe(0);
    h.sink.write({ a: 2 });
    expect(h.files.get('/ud/logs/loadkit.log')).toContain('"a":2');
    h.sink.disable();
    h.sink.clear();
    expect(h.files.size).toBe(0);
  });

  it('never throws; warns once per enable', () => {
    const boom = () => { throw new Error('disk full'); };
    const h = mk({ appendFileSync: boom as never });
    h.sink.enable();
    expect(() => { h.sink.write({ a: 1 }); h.sink.write({ a: 2 }); }).not.toThrow();
    expect(h.warn).toHaveBeenCalledTimes(1);
    h.sink.disable(); h.sink.enable();
    h.sink.write({ a: 3 });
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(() => mk({ rmSync: boom as never }).sink.clear()).not.toThrow();
    expect(mk({ rmSync: boom as never }).sink.clear()).toBe(false);
  });

  it('survives an entry that cannot be serialized', () => {
    const h = mk();
    h.sink.enable();
    const circ: Record<string, unknown> = {}; circ.self = circ;
    expect(() => h.sink.write(circ)).not.toThrow();
    expect(() => h.sink.write({ n: 1n })).not.toThrow();
  });
});

describe('logScriptContent', () => {
  it('is a /bin/sh script tailing the absolute path, quoted', () => {
    expect(logScriptContent('/home/deck/.config/loadkit/logs/loadkit.log'))
      .toBe('#!/bin/sh\nexec tail -n 200 -F "/home/deck/.config/loadkit/logs/loadkit.log"\n');
  });
  it('escapes characters that are special inside double quotes', () => {
    expect(logScriptContent('/a"b$c`d\\e/loadkit.log')).toContain('"/a\\"b\\$c\\`d\\\\e/loadkit.log"');
  });
});
