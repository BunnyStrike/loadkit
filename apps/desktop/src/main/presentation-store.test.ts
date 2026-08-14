import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPresentationOverride, writePresentationOverride } from './presentation-store';

describe('presentation-store', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'loadkit-presentation-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips each valid value', () => {
    for (const v of ['auto', 'desktop', 'big-picture'] as const) {
      writePresentationOverride(dir, v);
      expect(readPresentationOverride(dir)).toBe(v);
    }
  });

  it('a fresh dir with no file → auto', () => {
    expect(readPresentationOverride(dir)).toBe('auto');
  });

  it('a malformed file → auto', () => {
    const p = join(dir, 'loadkit', 'presentation.json');
    mkdirSync(join(dir, 'loadkit'), { recursive: true });
    writeFileSync(p, '{ not valid json');
    expect(readPresentationOverride(dir)).toBe('auto');
  });

  it('a validly-JSON but unrecognized value → auto', () => {
    const p = join(dir, 'loadkit', 'presentation.json');
    mkdirSync(join(dir, 'loadkit'), { recursive: true });
    writeFileSync(p, JSON.stringify({ value: 'nonsense' }));
    expect(readPresentationOverride(dir)).toBe('auto');
  });
});
