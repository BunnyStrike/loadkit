import { describe, it, expect } from 'vitest';
import {
  argvClaimsCacheWarmed, argvFlagValue, buildGamerunArgs, missingRequiredFlags, REQUIRED_GAMERUN_FLAGS,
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
