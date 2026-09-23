import { describe, it, expect } from 'vitest';
import { parseKeyValues } from '../steam/keyvalues';
import {
  buildLadderYaml, findGameResolutionGlobal, formatResolution, parseResolution, resolveRenderResolution,
} from './ladder';

const UHD = { width: 3840, height: 2160 };
const QHD = { width: 2560, height: 1440 };

describe('parseResolution / formatResolution', () => {
  it('reads WIDTHxHEIGHT, tolerating surrounding whitespace and an uppercase X', () => {
    expect(parseResolution('3840x2160')).toEqual(UHD);
    expect(parseResolution('  2560 X 1440 ')).toEqual(QHD);
  });

  // rigbench's own comparison tiers by HEIGHT, so "1440p" and "2560x1440" agree there. That
  // leniency is correct on the READING side of a comparison and wrong on the side that MINTS the
  // label: a rung we cannot state exactly is a rung we must not write.
  it('refuses everything that is not literally WIDTHxHEIGHT — including the tier names rigbench accepts', () => {
    for (const bad of ['1440p', '4k', 'Native', 'Default', '', '0', '1920', 'x1080', '1920x', '-1x-1', '1920*1080']) {
      expect(parseResolution(bad), bad).toBeNull();
    }
  });

  it('refuses non-strings rather than coercing them', () => {
    for (const bad of [null, undefined, 42, {}, ['3840x2160']]) {
      expect(parseResolution(bad)).toBeNull();
    }
  });

  it('round-trips through formatResolution', () => {
    expect(formatResolution(UHD)).toBe('3840x2160');
    expect(parseResolution(formatResolution(QHD))).toEqual(QHD);
  });
});

describe('findGameResolutionGlobal', () => {
  it('finds the key wherever it is nested, not at a fixed path', () => {
    const vdf = parseKeyValues(`
      "UserLocalConfigStore"
      {
        "friends" { "PersonaName" "deck" }
        "system"
        {
          "GameResolutionGlobal"  "3840x2160"
        }
      }
    `);
    expect(findGameResolutionGlobal(vdf)).toEqual(['3840x2160']);
  });

  it('is case-insensitive on the key — the on-disk casing is Valve\'s, not ours', () => {
    expect(findGameResolutionGlobal({ a: { gameresolutionglobal: '1920x1080' } })).toEqual(['1920x1080']);
  });

  it('returns distinct values in first-seen order, so two agreeing users read as agreement', () => {
    const node = { a: { GameResolutionGlobal: '3840x2160' }, b: { GameResolutionGlobal: '3840x2160' } };
    expect(findGameResolutionGlobal(node)).toEqual(['3840x2160']);
  });

  it('reports BOTH values when they disagree — resolveRenderResolution refuses on that, it does not vote', () => {
    const node = { a: { GameResolutionGlobal: '3840x2160' }, b: { GameResolutionGlobal: '2560x1440' } };
    expect(findGameResolutionGlobal(node)).toEqual(['3840x2160', '2560x1440']);
  });

  // FIX ROUND 1, IMPORTANT 3: raw-string dedupe made the SAME MODE, differently written, read as
  // two users disagreeing — a refusal with a wrong explanation, which the user cannot act on.
  it('dedupes by parsed MODE, not by raw string — differently-cased/spaced values are one value', () => {
    const node = { a: { GameResolutionGlobal: '3840x2160' }, b: { GameResolutionGlobal: '3840X2160' }, c: { GameResolutionGlobal: ' 3840 x 2160 ' } };
    expect(findGameResolutionGlobal(node)).toEqual(['3840x2160']);
  });

  it('canonicalizes what it returns, so the rung is stated one way regardless of how Steam wrote it', () => {
    expect(findGameResolutionGlobal({ s: { GameResolutionGlobal: '3840X2160' } })).toEqual(['3840x2160']);
  });

  it('keeps an UNPARSEABLE value verbatim, so the refusal can quote it back at the user', () => {
    expect(findGameResolutionGlobal({ s: { GameResolutionGlobal: 'Native' } })).toEqual(['Native']);
  });

  it('dedupes unparseable values case-insensitively too', () => {
    const node = { a: { GameResolutionGlobal: 'Native' }, b: { GameResolutionGlobal: 'native' } };
    expect(findGameResolutionGlobal(node)).toEqual(['Native']);
  });

  // FIX ROUND 1, IMPORTANT 3: localconfig.vdf carries per-app sections. A same-named key under one
  // of them yielded a second value and told a SINGLE-USER machine "your Steam users disagree".
  it('does NOT descend into the per-app subtree, so a per-app key cannot fake a multi-user conflict', () => {
    const vdf = parseKeyValues(`
      "UserLocalConfigStore"
      {
        "system" { "GameResolutionGlobal" "3840x2160" }
        "Software" { "Valve" { "Steam" { "apps"
        {
          "214490" { "GameResolutionGlobal" "1280x720" }
          "1091500" { "GameResolutionGlobal" "2560x1440" }
        } } } }
      }
    `);
    expect(findGameResolutionGlobal(vdf)).toEqual(['3840x2160']);
    expect(resolveRenderResolution({ display: UHD, gameResolutionGlobal: findGameResolutionGlobal(vdf), session: 'game' }))
      .toMatchObject({ ok: true, resolution: '3840x2160' });
  });

  it('still finds nothing when the ONLY values live under apps — an unset key stays a refusal, not a per-app guess', () => {
    const node = { UserLocalConfigStore: { apps: { '214490': { GameResolutionGlobal: '1280x720' } } } };
    expect(findGameResolutionGlobal(node)).toEqual([]);
  });

  it('ignores an empty/whitespace value rather than reporting it as "set"', () => {
    expect(findGameResolutionGlobal({ s: { GameResolutionGlobal: '   ' } })).toEqual([]);
  });

  it('returns [] for anything unusable and never throws', () => {
    expect(findGameResolutionGlobal(null)).toEqual([]);
    expect(findGameResolutionGlobal('nope')).toEqual([]);
    expect(findGameResolutionGlobal({})).toEqual([]);
    const hostile = {};
    Object.defineProperty(hostile, 'boom', { get() { throw new Error('nope'); }, enumerable: true });
    expect(() => findGameResolutionGlobal(hostile)).not.toThrow();
  });

  it('does not recurse without bound on a self-referential tree', () => {
    const node: Record<string, unknown> = {};
    node.self = node;
    expect(() => findGameResolutionGlobal(node)).not.toThrow();
  });
});

describe('resolveRenderResolution — desktop session', () => {
  it('uses the display mode; GameResolutionGlobal is a game-mode clamp and does not apply', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: [], session: 'desktop' });
    expect(r).toMatchObject({ ok: true, resolution: '3840x2160' });
  });

  it('does NOT refuse when a game-mode value disagrees — it has no effect on a desktop launch', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: ['2560x1440'], session: 'desktop' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.resolution).toBe('3840x2160');
      // ...but it is recorded, so a surprising rung can be explained after the fact.
      expect(r.detail).toContain('2560x1440');
    }
  });
});

describe('resolveRenderResolution — game session (the strict case)', () => {
  it('accepts when GameResolutionGlobal and the display agree', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: ['3840x2160'], session: 'game' });
    expect(r).toMatchObject({ ok: true, resolution: '3840x2160' });
  });

  // The observed hardware failure: unset does not mean "no clamp", it meant a ~75% render inset.
  it('REFUSES when GameResolutionGlobal is unset, naming the display and what to set it to', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: [], session: 'game' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('GameResolutionGlobal');
      expect(r.error).toContain('3840x2160');
    }
  });

  // This is the exact 2026-08-05 hardware failure, moved from "after a full capture" to "before
  // anything launches": rung 2560x1440, game rendered 3840x2160, rigbench refused to seal.
  it('REFUSES when the clamp and the display disagree, naming BOTH conflicting values', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: ['2560x1440'], session: 'game' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('2560x1440');
      expect(r.error).toContain('3840x2160');
    }
  });

  it('REFUSES when this machine\'s Steam users disagree, rather than picking one', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: ['3840x2160', '2560x1440'], session: 'game' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('disagree');
  });

  it.each(['Default', '4k', '1440p'])('REFUSES an unparseable clamp (%s) instead of falling back to the display mode', (raw) => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: [raw], session: 'game' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(raw);
  });

  // Steam Machine, 2026-09-23: a 3440x1440 display with Game Mode set to "Native" was refused.
  // "Native" is Steam's "the display's own resolution", so it agrees with the display by definition.
  it.each(['Native', 'native', ' NATIVE '])('accepts "%s" as the display mode', (raw) => {
    const r = resolveRenderResolution({ display: { width: 3440, height: 1440 }, gameResolutionGlobal: [raw], session: 'game' });
    expect(r).toMatchObject({ ok: true, resolution: '3440x1440' });
    if (r.ok) expect(r.detail).toContain('display\'s own resolution');
  });
});

describe('resolveRenderResolution — an unreadable display is a refusal, never a guess', () => {
  it.each([
    ['null', null],
    ['zero width', { width: 0, height: 2160 }],
    ['negative height', { width: 3840, height: -1 }],
    ['fractional', { width: 3840.5, height: 2160 }],
    ['NaN', { width: NaN, height: NaN }],
  ])('refuses on %s in either session', (_label, display) => {
    for (const session of ['game', 'desktop'] as const) {
      const r = resolveRenderResolution({ display: display as never, gameResolutionGlobal: ['3840x2160'], session });
      expect(r.ok).toBe(false);
    }
  });

  it('treats a non-array gameResolutionGlobal as "unset" rather than throwing', () => {
    const r = resolveRenderResolution({ display: UHD, gameResolutionGlobal: 'x' as never, session: 'game' });
    expect(r.ok).toBe(false);
  });
});

describe('buildLadderYaml', () => {
  it('emits rigbench\'s Ladder shape: the recipe id as `game`, one rung, the resolution', () => {
    expect(buildLadderYaml('alien-isolation', '3840x2160')).toContain('game: "alien-isolation"');
    expect(buildLadderYaml('alien-isolation', '3840x2160')).toContain('rungs:\n  - { resolution: "3840x2160" }');
  });

  // rigbench exits 2 on `ladder %s is for game %q, but --game is %q`, so these two must be the
  // same string by construction, not by convention.
  it('uses the recipe id verbatim as `game`, which is what --game must match', () => {
    expect(buildLadderYaml('cyberpunk2077', '1920x1080')).toContain('game: "cyberpunk2077"');
  });

  // rigbenchRecipeId reaches us from a blind-cast HTTP feed. As a YAML scalar the danger is not a
  // path escape but an INJECTION: a newline or quote would let the feed add rungs or change `game`,
  // and rigbench would execute it.
  it('THROWS on a recipe id that could inject YAML, rather than escaping it', () => {
    for (const hostile of [
      'alien"\nrungs:\n  - { resolution: "640x480" }\n#',
      'a: b',
      '../../etc/passwd',
      '',
      '.hidden',
      'has space',
    ]) {
      expect(() => buildLadderYaml(hostile, '3840x2160'), hostile).toThrow();
    }
  });

  it('THROWS on a resolution it cannot state exactly', () => {
    for (const bad of ['1440p', '', 'native', '3840 x 2160', '3840x2160\nrungs: []']) {
      expect(() => buildLadderYaml('alien-isolation', bad), bad).toThrow();
    }
  });

  it('THROWS on non-string inputs rather than stringifying them', () => {
    expect(() => buildLadderYaml(undefined as never, '3840x2160')).toThrow();
    expect(() => buildLadderYaml('alien-isolation', null as never)).toThrow();
  });

  it('produces exactly one rung — a Layer 1 run measures one resolution, not a sweep', () => {
    const yaml = buildLadderYaml('alien-isolation', '2560x1440');
    expect(yaml.split('\n').filter((l) => l.trim().startsWith('- '))).toHaveLength(1);
  });
});

describe('the resolution a ladder is built from is the one that was resolved', () => {
  // The end-to-end invariant this module exists for: whatever resolveRenderResolution approves is
  // what lands in the ladder, byte for byte. A transformation between the two is exactly how a
  // 4K capture ends up labelled 1440p.
  it('carries resolveRenderResolution\'s answer into the ladder unchanged', () => {
    const r = resolveRenderResolution({ display: QHD, gameResolutionGlobal: ['2560x1440'], session: 'game' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(buildLadderYaml('alien-isolation', r.resolution)).toContain(`resolution: "${r.resolution}"`);
    expect(r.resolution).toBe(formatResolution(QHD));
  });
});
