import { describe, expect, it } from 'vitest';
import { cleanExitFrom, markSessionEnd, markSessionStart, sessionMarkerPath } from './session-marker';

describe('session marker', () => {
  it('first run reports null regardless of the marker', () => {
    expect(cleanExitFrom({ markerExisted: false, firstRun: true })).toBeNull();
    expect(cleanExitFrom({ markerExisted: true, firstRun: true })).toBeNull();
  });
  it('a leftover marker means the last session ended without quit', () => {
    expect(cleanExitFrom({ markerExisted: true, firstRun: false })).toBe(false);
    expect(cleanExitFrom({ markerExisted: false, firstRun: false })).toBe(true);
  });
  it('markSessionStart reports whether a marker was there and writes the new one', () => {
    const writes: [string, string][] = [];
    expect(markSessionStart({ exists: () => true, write: (p, s) => { writes.push([p, s]); } }, '/u/loadkit/session.lock', 'sess-1')).toEqual({ markerExisted: true });
    expect(writes).toEqual([['/u/loadkit/session.lock', 'sess-1']]);
  });
  it('markSessionEnd swallows a remove error', () => {
    expect(() => markSessionEnd({ remove: () => { throw new Error('ENOENT'); } }, 'p')).not.toThrow();
  });
  it('path', () => expect(sessionMarkerPath('/u')).toBe('/u/loadkit/session.lock'));
});
