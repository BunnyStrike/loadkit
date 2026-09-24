import { describe, it, expect } from 'vitest';
import {
  argvClaimsCacheWarmed, argvFlagValue, buildGamerunArgs, buildRunArgv, evidencePaths,
  missingRequiredFlags, REQUIRED_GAMERUN_FLAGS, WARMUP_PASSES,
} from './rigbench-argv';

const BASE = {
  recipeId: 'alien-isolation',
  statusPath: '/home/deck/loadkit/bench/status/status-abc.json',
  recipesDir: '/home/deck/loadkit/bench/recipes/alien-isolation',
  ladderPath: '/home/deck/loadkit/bench/ladders/alien-isolation.yaml',
  bundlesDir: '/home/deck/loadkit/bench/bundles',
  storePath: '/home/deck/loadkit/bench/index.sqlite',
  cacheWarmed: false,
};

describe('buildGamerunArgs — the flags the old inline argv was missing', () => {
  it('is a `gamerun` invocation', () => {
    expect(buildGamerunArgs(BASE)[0]).toBe('gamerun');
  });

  // THE defect: gamerun requires --ladder for any non-fixed-route recipe and exits 2 before
  // launching anything. The old argv never passed it, so every Layer 1 benchmark would have failed.
  it('always passes --ladder', () => {
    expect(argvFlagValue(buildGamerunArgs(BASE), '--ladder')).toBe(BASE.ladderPath);
  });

  // --bundles/--store default to `bundles`/`index.sqlite` RELATIVE TO CWD. Unset does not mean
  // "somewhere sensible", it means sealed evidence lands wherever Electron was started from.
  it('always passes --bundles and --store as ABSOLUTE paths, never leaving the CWD-relative defaults', () => {
    const args = buildGamerunArgs(BASE);
    expect(argvFlagValue(args, '--bundles')).toBe(BASE.bundlesDir);
    expect(argvFlagValue(args, '--store')).toBe(BASE.storePath);
    expect(argvFlagValue(args, '--bundles')?.startsWith('/')).toBe(true);
    expect(argvFlagValue(args, '--store')?.startsWith('/')).toBe(true);
  });

  it('leaves no required flag unset', () => {
    expect(missingRequiredFlags(buildGamerunArgs(BASE))).toEqual([]);
    expect(REQUIRED_GAMERUN_FLAGS).toContain('--ladder');
  });

  it('points --status-file at the path it was given, positionally', () => {
    expect(argvFlagValue(buildGamerunArgs(BASE), '--status-file')).toBe(BASE.statusPath);
  });

  it('passes --game as the recipe id, which must equal the ladder file\'s own `game`', () => {
    expect(argvFlagValue(buildGamerunArgs(BASE), '--game')).toBe('alien-isolation');
  });
});

describe('buildGamerunArgs — --routes', () => {
  it('is omitted entirely when the target has no route (standalone/fixed-route recipes have none)', () => {
    expect(buildGamerunArgs(BASE)).not.toContain('--routes');
  });

  it('is passed when present', () => {
    const args = buildGamerunArgs({ ...BASE, routesDir: '/routes/x' });
    expect(argvFlagValue(args, '--routes')).toBe('/routes/x');
  });

  // `--routes ''` would point rigbench at the CWD — the same class of bug as the missing
  // --bundles/--store defaults.
  it('is omitted rather than passed empty', () => {
    expect(buildGamerunArgs({ ...BASE, routesDir: '   ' })).not.toContain('--routes');
  });
});

describe('buildGamerunArgs — --cache-warmed is a claim, not a formatting detail', () => {
  it('is absent by default, which correctly marks the aggregate invalid', () => {
    expect(argvClaimsCacheWarmed(buildGamerunArgs(BASE))).toBe(false);
  });

  it('is present only when explicitly affirmed', () => {
    expect(argvClaimsCacheWarmed(buildGamerunArgs({ ...BASE, cacheWarmed: true }))).toBe(true);
  });

  it('is not affirmed by a truthy non-true value — the claim requires the boolean, not coercion', () => {
    expect(argvClaimsCacheWarmed(buildGamerunArgs({ ...BASE, cacheWarmed: 1 as never }))).toBe(false);
  });
});

describe('buildGamerunArgs — --uncap', () => {
  it('asks rigbench to lift limiters only when told to', () => {
    expect(buildGamerunArgs(BASE)).not.toContain('--uncap');
    expect(buildGamerunArgs({ ...BASE, uncap: true })).toContain('--uncap');
  });
});

describe('buildGamerunArgs — --passes', () => {
  it('leaves the pass count to the recipe unless one is given', () => {
    expect(buildGamerunArgs(BASE)).not.toContain('--passes');
    expect(argvFlagValue(buildGamerunArgs({ ...BASE, passes: 1 }), '--passes')).toBe('1');
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses %s passes rather than hand rigbench a count it would ignore or reject', (passes) => {
    expect(() => buildGamerunArgs({ ...BASE, passes })).toThrow(/--passes/);
  });
});

describe('buildGamerunArgs — refuses to build a command line rigbench would reject', () => {
  it.each(['recipeId', 'statusPath', 'recipesDir', 'ladderPath', 'bundlesDir', 'storePath'])(
    'throws when %s is missing',
    (field) => {
      expect(() => buildGamerunArgs({ ...BASE, [field]: undefined } as never)).toThrow();
      expect(() => buildGamerunArgs({ ...BASE, [field]: '' } as never)).toThrow();
      expect(() => buildGamerunArgs({ ...BASE, [field]: '   ' } as never)).toThrow();
    },
  );

  it('names the offending flag in the error, so a wiring bug is diagnosable from the log alone', () => {
    expect(() => buildGamerunArgs({ ...BASE, ladderPath: '' })).toThrow(/--ladder/);
  });
});

describe('argvFlagValue / argvClaimsCacheWarmed are positional and fail closed', () => {
  // args.includes(v) is blind to WHICH flag a value belongs to — the hole run.ts's fix round 3
  // closed for --status-file, kept closed here for every flag.
  it('reads the value AFTER the flag, not merely "is this string present"', () => {
    const args = ['gamerun', '--status-file', '/elsewhere.json', '--recipes', '/tmp/s.json'];
    expect(argvFlagValue(args, '--status-file')).toBe('/elsewhere.json');
    expect(argvFlagValue(args, '--ladder')).toBeUndefined();
  });

  it('returns undefined for a trailing flag with no value', () => {
    expect(argvFlagValue(['gamerun', '--ladder'], '--ladder')).toBeUndefined();
  });

  it('never throws on a non-array or an exotic array-like', () => {
    expect(argvFlagValue('nope', '--ladder')).toBeUndefined();
    expect(argvClaimsCacheWarmed(null)).toBe(false);
    const hostile = ['gamerun'] as unknown as string[];
    hostile.indexOf = () => { throw new Error('nope'); };
    expect(() => argvFlagValue(hostile, '--ladder')).not.toThrow();
    expect(argvClaimsCacheWarmed(hostile)).toBe(false);
  });

  it('missingRequiredFlags reports exactly what an incomplete argv is missing', () => {
    // The pre-fix argv, verbatim from main/index.ts before this change.
    const old = ['gamerun', '--game', 'alien-isolation', '--status-file', '/s.json', '--recipes', '/r'];
    expect(missingRequiredFlags(old)).toEqual(['--ladder', '--bundles', '--store']);
  });
});

// ---------------------------------------------------------------------------------------------
// FIX ROUND 1, IMPORTANT 1 — the measured/warm-up evidence split, now decided in a TESTED module.
//
// It used to live in main/index.ts as a `kind: 'measured' | 'warmup'` string threaded through two
// helpers, in the one file in this feature with no tests. Flipping one `argsFor('warmup')` to
// `argsFor('measured')`, or collapsing either ternary, would have sealed discarded COLD passes into
// the real bundles/ and index.sqlite with every test still green. These tests are what makes both
// of those edits fail.
// ---------------------------------------------------------------------------------------------
const BENCH_ROOT = '/home/deck/.config/Loadkit/loadkit/bench';

describe('evidencePaths — a warm-up can never be pointed at the real evidence store', () => {
  it('puts both kinds inside the bench data dir, never at a CWD-relative default', () => {
    for (const kind of ['measured', 'warmup'] as const) {
      const { bundlesDir, storePath } = evidencePaths(BENCH_ROOT, kind);
      expect(bundlesDir.startsWith(`${BENCH_ROOT}/`), kind).toBe(true);
      expect(storePath.startsWith(`${BENCH_ROOT}/`), kind).toBe(true);
    }
  });

  // THE invariant. Collapsing either ternary in this function fails here.
  it('gives measured and warm-up DIFFERENT bundle dirs and DIFFERENT sqlite files', () => {
    const measured = evidencePaths(BENCH_ROOT, 'measured');
    const warmup = evidencePaths(BENCH_ROOT, 'warmup');
    expect(warmup.bundlesDir).not.toBe(measured.bundlesDir);
    expect(warmup.storePath).not.toBe(measured.storePath);
  });

  it('makes them SIBLINGS, so neither can contain the other — isolation is a property of the path', () => {
    const measured = evidencePaths(BENCH_ROOT, 'measured');
    const warmup = evidencePaths(BENCH_ROOT, 'warmup');
    expect(warmup.bundlesDir.startsWith(`${measured.bundlesDir}/`)).toBe(false);
    expect(measured.bundlesDir.startsWith(`${warmup.bundlesDir}/`)).toBe(false);
  });

  it('never crosses the two — a warm-up store is not a measured bundles dir and vice versa', () => {
    const all = [
      ...Object.values(evidencePaths(BENCH_ROOT, 'measured')),
      ...Object.values(evidencePaths(BENCH_ROOT, 'warmup')),
    ];
    expect(new Set(all).size).toBe(4);
  });
});

describe('buildRunArgv — the wiring gets both builders already paired, so it cannot mispair them', () => {
  const builders = buildRunArgv({
    recipeId: 'alien-isolation',
    recipesDir: '/r/alien-isolation',
    ladderPath: '/l/alien-isolation.yaml',
    benchRootDir: BENCH_ROOT,
  });

  it('produces complete argvs for both passes', () => {
    expect(missingRequiredFlags(builders.buildArgs('/s/measured.json', { cacheWarmed: false }))).toEqual([]);
    expect(missingRequiredFlags(builders.warmup.buildArgs('/s/warm.json'))).toEqual([]);
  });

  // Swapping `measured` and `warmup` inside buildRunArgv fails here.
  it('the warm-up argv writes NOWHERE the measured argv writes', () => {
    const measured = builders.buildArgs('/s/measured.json', { cacheWarmed: false });
    const warmup = builders.warmup.buildArgs('/s/warm.json');
    for (const flag of ['--bundles', '--store']) {
      expect(argvFlagValue(warmup, flag), flag).toBeDefined();
      expect(argvFlagValue(warmup, flag), flag).not.toBe(argvFlagValue(measured, flag));
    }
  });

  // The warm-up only has to populate the shader cache; every pass after the first was a full game
  // launch that was thrown away. The measured passes stay the recipe's to decide.
  it('the warm-up runs one pass, and the measured run keeps the recipe\'s count', () => {
    expect(WARMUP_PASSES).toBe(1);
    expect(argvFlagValue(builders.warmup.buildArgs('/s/warm.json'), '--passes')).toBe('1');
    expect(builders.buildArgs('/s/m.json', { cacheWarmed: true })).not.toContain('--passes');
  });

  it('the warm-up can never affirm --cache-warmed — its builder takes no option to get wrong', () => {
    expect(argvClaimsCacheWarmed(builders.warmup.buildArgs('/s/warm.json'))).toBe(false);
    // ...and the measured one still honours the claim it is given.
    expect(argvClaimsCacheWarmed(builders.buildArgs('/s/m.json', { cacheWarmed: true }))).toBe(true);
    expect(argvClaimsCacheWarmed(builders.buildArgs('/s/m.json', { cacheWarmed: false }))).toBe(false);
  });

  it('does not affirm --cache-warmed for a truthy non-true option', () => {
    expect(argvClaimsCacheWarmed(builders.buildArgs('/s/m.json', { cacheWarmed: 1 as never }))).toBe(false);
  });

  it('both builders point --status-file at the path they were given, and at nothing else', () => {
    expect(argvFlagValue(builders.buildArgs('/s/a.json', { cacheWarmed: false }), '--status-file')).toBe('/s/a.json');
    expect(argvFlagValue(builders.warmup.buildArgs('/s/b.json'), '--status-file')).toBe('/s/b.json');
  });

  it('carries --routes into both passes when the target has one', () => {
    const withRoutes = buildRunArgv({
      recipeId: 'cyberpunk2077', recipesDir: '/r', routesDir: '/routes', ladderPath: '/l.yaml', benchRootDir: BENCH_ROOT,
    });
    expect(argvFlagValue(withRoutes.buildArgs('/s.json', { cacheWarmed: false }), '--routes')).toBe('/routes');
    expect(argvFlagValue(withRoutes.warmup.buildArgs('/s.json'), '--routes')).toBe('/routes');
  });

  it('both passes name the SAME game and the SAME ladder — a warm-up warms the cache for THIS run', () => {
    const measured = builders.buildArgs('/s/a.json', { cacheWarmed: false });
    const warmup = builders.warmup.buildArgs('/s/b.json');
    expect(argvFlagValue(warmup, '--game')).toBe(argvFlagValue(measured, '--game'));
    expect(argvFlagValue(warmup, '--ladder')).toBe(argvFlagValue(measured, '--ladder'));
    expect(argvFlagValue(warmup, '--recipes')).toBe(argvFlagValue(measured, '--recipes'));
  });

  // The warm-up must warm the same uncapped pipeline the measured passes run on.
  it('carries --uncap on both the measured and the warm-up argv', () => {
    const b = buildRunArgv({ recipeId: 'alien-isolation', recipesDir: '/r', ladderPath: '/l.yaml', benchRootDir: BENCH_ROOT, uncap: true });
    expect(b.buildArgs('/s/m.json', { cacheWarmed: false })).toContain('--uncap');
    expect(b.warmup.buildArgs('/s/w.json')).toContain('--uncap');
  });
});
