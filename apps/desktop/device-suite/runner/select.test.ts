// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { filterResults, malformedEntries, scenarioRuns, selects, unknownEntries, unmatchedEntries } from './select';

describe('--only selection', () => {
  it('selects everything when nothing was asked for', () => {
    expect(selects(undefined, 'handoff.launch')).toBe(true);
    expect(scenarioRuns(undefined, 'crash')).toBe(true);
  });

  it('an entry selects the id equal to it and every id under it, never a longer word that merely starts with it', () => {
    expect(selects(['handoff'], 'handoff.launch')).toBe(true);
    expect(selects(['handoff.game.probe'], 'handoff.game.probe.lands')).toBe(true);
    expect(selects(['handoff.game.probe'], 'handoff.game.probe')).toBe(true);
    expect(selects(['handoff.game.probe'], 'handoff.game.probes.held')).toBe(false);
    expect(selects(['handoff.game.probe'], 'handoff.gameQuit.probe')).toBe(false);
    expect(selects(['handoff.launch'], 'handoff')).toBe(false);
  });

  it('a scenario runs when an entry is its id or sits under it', () => {
    expect(scenarioRuns(['handoff'], 'handoff')).toBe(true);
    expect(scenarioRuns(['handoff.launch', 'feel.rapid'], 'handoff')).toBe(true);
    expect(scenarioRuns(['handoff.launch', 'feel.rapid'], 'feel')).toBe(true);
    expect(scenarioRuns(['handoff.launch'], 'crash')).toBe(false);
    expect(scenarioRuns(['handoffs'], 'handoff')).toBe(false);
  });

  it('reports entries that no scenario owns', () => {
    expect(unknownEntries(['handoff.launch', 'feel', 'zzz', 'crashy.x'], ['handoff', 'feel', 'crash'])).toEqual(['zzz', 'crashy.x']);
    expect(unknownEntries(undefined, ['handoff'])).toEqual([]);
  });

  it('keeps the results under a requested prefix and the scenario failures it must never hide', () => {
    const r = (id: string, status: 'pass' | 'fail' = 'pass') => ({ id, scenario: id.split('.')[0]!, status, detail: '' });
    const all = [r('handoff.launch'), r('handoff.game.probe.held'), r('handoff.quitLoadkit'), r('handoff.error', 'fail'), r('handoff.timeout', 'fail'), r('feel.rapid')];
    expect(filterResults(['handoff.launch', 'handoff.game.probe'], all).map((x) => x.id)).toEqual([
      'handoff.launch', 'handoff.game.probe.held', 'handoff.error', 'handoff.timeout',
    ]);
    expect(filterResults(undefined, all)).toHaveLength(6);
    expect(filterResults(['handoff'], all)).toHaveLength(5);
  });

  it('finds entries that matched no result: a mistyped prefix, but not one whose scenario failed as a whole', () => {
    const r = (id: string, status: 'pass' | 'fail' = 'pass') => ({ id, scenario: id.split('.')[0]!, status, detail: '' });
    const results = [r('handoff.launch'), r('handoff.game.probe.held'), r('feel.rapid')];
    expect(unmatchedEntries(['handoff.launch', 'handoff.game.probe', 'feel'], results)).toEqual([]);
    expect(unmatchedEntries(['handoff.lanch', 'feel.rapd', 'handoff'], results)).toEqual(['handoff.lanch', 'feel.rapd']);
    expect(unmatchedEntries(['handoff.lanch'], [r('handoff.error', 'fail')])).toEqual([]);
    expect(unmatchedEntries(undefined, results)).toEqual([]);
  });

  it('rejects empty or malformed entries', () => {
    expect(malformedEntries(['handoff', 'handoff.game.probe', 'feel.rapid'])).toEqual([]);
    expect(malformedEntries(['handoff.', '.x', 'a..b', 'a b', '', 'ha/ndoff'])).toEqual(['handoff.', '.x', 'a..b', 'a b', '', 'ha/ndoff']);
  });
});
