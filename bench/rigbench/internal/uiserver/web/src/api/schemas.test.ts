import { describe, it, expect } from 'vitest';
import { RunSummary, Device, GameSummary, ScoreEnvelope } from './schemas';
import runs from './fixtures/runs.json';
import devices from './fixtures/devices.json';
import games from './fixtures/games.json';
import score from './fixtures/score.json';

// These fixtures are emitted by internal/uiserver/parity_test.go from the REAL
// handlers. If a Go handler changes shape and a zod schema does not, this
// fails - which is the only thing standing between the two halves and a
// silent drift that shows up as a blank screen.
describe('Go -> zod parity', () => {
  it('parses real /api/runs output', () => {
    expect(() => RunSummary.array().parse(runs)).not.toThrow();
  });
  it('parses real /api/devices output', () => {
    expect(() => Device.array().parse(devices)).not.toThrow();
  });
  it('parses real /api/games output', () => {
    expect(() => GameSummary.array().parse(games)).not.toThrow();
  });
  it('parses real /api/score output', () => {
    expect(() => ScoreEnvelope.parse(score)).not.toThrow();
  });
  it('types every aggregate, so the Score screen can reach its evidence without a cast', () => {
    // aggregates used to be z.record(z.string(), z.unknown()), which parsed
    // fine and told the UI nothing - the screen could not render bundle_hashes
    // without casting away the type. Parsing is not the assertion here;
    // reaching the fields is.
    const parsed = ScoreEnvelope.parse(score);
    const agg = parsed.profile.aggregates['alien-isolation'];
    expect(agg.bundle_hashes.length).toBeGreaterThan(0);
    expect(agg.n_passes).toBeGreaterThan(0);
    expect(agg.valid).toBe(true);
  });
  it('rejects an aggregate that lost its bundle hashes', () => {
    // The same rule RunSummary enforces, one level down: a folded figure whose
    // evidence field is GONE must fail to parse rather than reach a screen.
    const stripped = JSON.parse(JSON.stringify(score));
    delete stripped.profile.aggregates['alien-isolation'].bundle_hashes;
    expect(() => ScoreEnvelope.parse(stripped)).toThrow();
  });
  it('accepts an aggregate with zero bundle hashes, because a fully-quarantined workload has none', () => {
    // profile.schema.json declares minItems: 0 and score.Aggregate_ emits []
    // when every pass of a workload was quarantined. Rejecting that here
    // failed the parse of the WHOLE envelope, so one fully-quarantined
    // workload blanked the Score screen for every clean workload beside it -
    // failing toward "no screen", which is not the same as failing toward
    // "no number". The empty list always arrives with valid: false; Score.tsx
    // is what refuses the valid: true + no hashes combination.
    const empty = JSON.parse(JSON.stringify(score));
    empty.profile.aggregates['alien-isolation'].bundle_hashes = [];
    empty.profile.aggregates['alien-isolation'].n_passes = 0;
    empty.profile.aggregates['alien-isolation'].valid = false;
    empty.profile.aggregates['alien-isolation'].invalid_reason =
      'no passes (all 3 excluded by quarantine)';
    expect(() => ScoreEnvelope.parse(empty)).not.toThrow();
  });
  it('carries the aggregate flag, and still parses a run from a server without it', () => {
    // The golden fixture holds both kinds: aggregate-only devA passes and a
    // measured devB run. Reaching the field typed is the assertion.
    const parsed = RunSummary.array().parse(runs);
    expect(parsed.some((r) => r.aggregate === true)).toBe(true);
    expect(parsed.some((r) => r.aggregate === false)).toBe(true);
    // An older server never sent the key. That must parse (to undefined =
    // unknown), not blank the Results screen.
    const legacy = (runs as unknown[]).map((r) => {
      const { aggregate, ...rest } = r as Record<string, unknown>;
      return rest;
    });
    const old = RunSummary.array().parse(legacy);
    expect(old.every((r) => r.aggregate === undefined)).toBe(true);
    // ...but a wrong type is drift, not an older server.
    const bad = JSON.parse(JSON.stringify(runs));
    bad[0].aggregate = 'yes';
    expect(() => RunSummary.array().parse(bad)).toThrow();
  });
  it('rejects a run that lost its evidence', () => {
    const stripped = (runs as unknown[]).map((r) => {
      const { bundle_hash, ...rest } = r as Record<string, unknown>;
      return rest;
    });
    expect(() => RunSummary.array().parse(stripped)).toThrow();
  });
});
