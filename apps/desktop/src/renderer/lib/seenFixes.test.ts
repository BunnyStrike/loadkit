import { describe, it, expect } from 'vitest';
import { createSeenFixes } from './seenFixes';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
};

describe('seenFixes', () => {
  it('first seed records everything, so nothing is new', () => {
    const s = createSeenFixes(memory());
    s.seed({ 'steam:1': ['a', 'b'] });
    expect(s.newFixes('steam:1', ['a', 'b'], [])).toEqual([]);
  });
  it('a later id is new until marked seen', () => {
    const s = createSeenFixes(memory());
    s.seed({ 'steam:1': ['a'] });
    expect(s.newFixes('steam:1', ['a', 'c'], [])).toEqual(['c']);
    s.markSeen('steam:1', ['c']);
    expect(s.newFixes('steam:1', ['a', 'c'], [])).toEqual([]);
  });
  it('applied ids and ids not applicable are never new', () => {
    const s = createSeenFixes(memory());
    s.seed({ 'steam:9': ['seed'] });
    expect(s.newFixes('steam:1', ['x', 'y'], ['x'])).toEqual(['y']);
    s.markSeen('steam:1', ['zzz']);
    expect(s.newFixes('steam:1', ['y'], [])).toEqual(['y']);
  });
  it('seeds only once', () => {
    const s = createSeenFixes(memory());
    s.seed({ 'steam:1': ['a'] });
    s.seed({ 'steam:1': ['b'] });
    expect(s.newFixes('steam:1', ['b'], [])).toEqual(['b']);
  });
  it('shows nothing before the first seed', () => {
    expect(createSeenFixes(memory()).newFixes('steam:1', ['a'], [])).toEqual([]);
  });
  it('an all-empty seed does not close the window; ids arriving next are baseline', () => {
    const s = createSeenFixes(memory());
    s.seed({ 'steam:1': [] });
    expect(s.newFixes('steam:1', ['a'], [])).toEqual([]);
    s.seed({ 'steam:1': ['a'], 'steam:2': [] });
    expect(s.newFixes('steam:1', ['a'], [])).toEqual([]);
    expect(s.newFixes('steam:1', ['a', 'b'], [])).toEqual(['b']);
  });
});
