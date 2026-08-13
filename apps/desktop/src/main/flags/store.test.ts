import { describe, expect, it, vi } from 'vitest';
import { flagsPath, loadBetaOptIn, saveBetaOptIn } from './store';

const P = '/u/loadkit/flags.json';
const reading = (raw: string | null) => () => raw;

describe('flagsPath', () => {
  it('keeps state under the app-owned loadkit directory', () => {
    expect(flagsPath('/u')).toBe('/u/loadkit/flags.json');
  });
});

describe('loadBetaOptIn', () => {
  it('is off when the file does not exist', () => {
    expect(loadBetaOptIn(reading(null), P)).toBe(false);
  });

  it('is on for a stored true', () => {
    expect(loadBetaOptIn(reading('{"beta":true}'), P)).toBe(true);
  });

  it('is off for a stored false', () => {
    expect(loadBetaOptIn(reading('{"beta":false}'), P)).toBe(false);
  });

  // Fail closed: unreadable state must not brick the app, and must not silently enable anything.
  it('is off when the file is corrupt', () => {
    expect(loadBetaOptIn(reading('{not json'), P)).toBe(false);
  });

  // Only a real boolean true counts. A truthy string must NOT enable beta, or a hand-edited
  // file turns features on by accident.
  it('is off for a truthy non-boolean', () => {
    expect(loadBetaOptIn(reading('{"beta":"yes"}'), P)).toBe(false);
  });

  it('is off when the JSON is valid but not an object', () => {
    expect(loadBetaOptIn(reading('true'), P)).toBe(false);
  });

  it('is off when the reader itself throws', () => {
    expect(loadBetaOptIn(() => { throw new Error('EACCES'); }, P)).toBe(false);
  });
});

describe('saveBetaOptIn', () => {
  it('writes the flag as JSON at the given path', () => {
    const writeText = vi.fn();
    saveBetaOptIn(writeText, P, true);
    expect(writeText).toHaveBeenCalledTimes(1);
    const [path, body] = writeText.mock.calls[0];
    expect(path).toBe(P);
    expect(JSON.parse(body)).toEqual({ beta: true });
  });

  it('round-trips through loadBetaOptIn', () => {
    let stored: string | null = null;
    saveBetaOptIn((_p, s) => { stored = s; }, P, true);
    expect(loadBetaOptIn(() => stored, P)).toBe(true);
  });

  // The reason this module does not reuse createJsonFileStore: that helper ignores write
  // errors. A toggle that appears to save but did not is worse than one that visibly fails,
  // because the next bug report describes a state the user was never in.
  it('PROPAGATES a write failure instead of swallowing it', () => {
    expect(() => saveBetaOptIn(() => { throw new Error('EROFS'); }, P, true)).toThrow('EROFS');
  });
});
