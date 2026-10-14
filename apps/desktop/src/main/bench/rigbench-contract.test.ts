import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLadderYaml } from './ladder';
import { buildGamerunArgs, buildRunArgv, FLAG_LADDER } from './rigbench-argv';
import { limiterRestoreArgv } from './limiter-restore';

// THE GUARD THAT WAS MISSING.
//
// Task 7's suite injected `buildArgs` and asserted the PLUMBING — that an argv reaches `spawn`,
// that it references the status path we generated. Nothing ever ran the argv past real `gamerun`.
// So an argv with no `--ladder` shipped, and `gamerun` would have exited 2 for every Layer 1
// benchmark, before launching anything. That is the same shape as the defects tasks 6 and 7 kept
// producing: a contract asserted in tests and never exercised against the thing on the other side.
//
// This file closes it the cheap way the design called for: build the argv with the SAME function
// production uses, hand it to a real rigbench binary, and assert the binary accepts it.
//
// HOW IT STOPS SAFELY. `gamerun` really does drive a game, so the probe must be refused — but
// refused LATER than every gate we are testing. The probe recipe is a `standalone_benchmark` with
// platform sections for every GOOS and no `process_name`, which is:
//   * accepted by gamerecipe.Load (process_name is not validated at load time),
//   * found by PlatformFor on linux, darwin and windows alike,
//   * carried past the --ladder gate, the ladder/game-id match, device + platform attribution and
//     the session gate,
//   * and then refused by runStandaloneGamerun's very first check —
//     `standalone recipe %q must declare platform process_name` — which runs BEFORE any launch,
//     any Steam call, and any capture.
// So a pass means "every exit-2 gate accepted this argv", and nothing is ever launched.
//
// SKIPS CLEANLY when no binary is available, so CI stays green: rigbench is a separate repo with no
// darwin release and Loadkit's CI has no copy of it. Point RIGBENCH_BIN at a build (or put
// `rigbench` on PATH) to actually run it:
//
//     RIGBENCH_BIN=/path/to/rigbench pnpm --filter @novalite/loadkit-desktop test
//
// A skip is a real gap, not a pass. The design note that asked for this test asked for a hardware
// acceptance gate alongside it, and treating that gate as blocking rather than aspirational is
// still the other half of the job.

const PROBE_RECIPE_ID = 'loadkit-argv-probe';
const PROBE_RESOLUTION = '1920x1080';

/** An executable rigbench, or null when this machine has none. */
function findRigbench(): string | null {
  for (const key of ['RIGBENCH_BIN', 'LOADKIT_RIGBENCH_BIN']) {
    const candidate = process.env[key];
    if (candidate && existsSync(candidate)) {
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Named but not executable: fall through to PATH rather than fail the suite on a stale env.
      }
    }
  }
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['rigbench'], { encoding: 'utf8' });
  const found = which.status === 0 ? which.stdout.split('\n')[0]?.trim() : '';
  return found && existsSync(found) ? found : null;
}

const RIGBENCH = findRigbench();

/** Drop a `--flag <value>` pair from an argv — used to build the negative controls that prove this
 *  test actually has teeth (a test that only ever asserts "the good argv is accepted" cannot tell
 *  a working gate from an absent one). */
function withoutFlag(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  if (i === -1) return [...args];
  return [...args.slice(0, i), ...args.slice(i + 2)];
}

describe.skipIf(RIGBENCH === null)(`rigbench gamerun accepts the argv Loadkit builds (binary: ${RIGBENCH ?? 'none — skipped'})`, () => {
  let dir: string;
  let args: string[];

  const run = (argv: string[]) =>
    spawnSync(RIGBENCH as string, argv, { encoding: 'utf8', timeout: 60_000, cwd: dir });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'loadkit-rigbench-contract-'));
    const recipesDir = join(dir, 'recipes');
    mkdirSync(recipesDir, { recursive: true });
    // See this file's header for why every field here is load-bearing, in particular the ABSENT
    // process_name (the safe stop) and the three platform sections (so the probe reaches the
    // --ladder gate on darwin/linux/windows alike rather than dying at "not runnable here").
    writeFileSync(join(recipesDir, 'probe.yaml'), [
      `id: ${PROBE_RECIPE_ID}`,
      'appid: "0"',
      'kind: standalone_benchmark',
      'result_format: alien-isolation',
      'platforms:',
      '  linux: {}',
      '  darwin: {}',
      '  windows: {}',
      '',
    ].join('\n'), 'utf8');

    // The ladder comes from the PRODUCTION generator, not a fixture: `gamerun` exits 2 when the
    // ladder's own `game` disagrees with --game, so this also proves ladder.ts and the argv agree.
    const ladderPath = join(dir, 'ladder.yaml');
    writeFileSync(ladderPath, buildLadderYaml(PROBE_RECIPE_ID, PROBE_RESOLUTION), 'utf8');

    // The argv under test is built by the SAME function main/index.ts's runBenchmark uses.
    args = buildGamerunArgs({
      recipeId: PROBE_RECIPE_ID,
      statusPath: join(dir, 'status.json'),
      recipesDir,
      ladderPath,
      bundlesDir: join(dir, 'bundles'),
      storePath: join(dir, 'index.sqlite'),
      cacheWarmed: false,
    });
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('parses the argv and passes every gate that exits 2 before anything launches', () => {
    const r = run(args);
    const stderr = r.stderr ?? '';
    // Exit 2 is `gamerun`'s "I refused your command line" code: an unparseable flag, a missing
    // required flag, or a ladder that names a different game. Any other code means the argv itself
    // was accepted and the run stopped for a reason about this MACHINE, which is all a contract
    // test can ask for off-hardware.
    expect(stderr).not.toMatch(/flag provided but not defined/);
    expect(stderr).not.toMatch(/is required/);
    expect(r.status, `rigbench refused the argv:\n${stderr}`).not.toBe(2);
  });

  // The warm-up's argv carries --passes, which the measured one doesn't: it must clear the same
  // gates, or every warm-up would exit 2 and every run would be measured cold.
  it('parses the warm-up argv too, --passes included', () => {
    const warm = buildRunArgv({
      recipeId: PROBE_RECIPE_ID, recipesDir: join(dir, 'recipes'), ladderPath: join(dir, 'ladder.yaml'), benchRootDir: dir,
    }).warmup.buildArgs(join(dir, 'warm-status.json'));
    const r = run([...warm, '--device', 'contract-probe-device', '--platform', 'contract-probe-platform']);
    expect(r.stderr ?? '').not.toMatch(/flag provided but not defined/);
    expect(r.status, `rigbench refused the warm-up argv:\n${r.stderr ?? ''}`).not.toBe(2);
    expect(`${r.stdout ?? ''}${r.stderr ?? ''}`).toMatch(/must declare platform process_name/);
  });

  it('reaches the standalone executor — i.e. it got past --ladder, the ladder/game match and the session gate', () => {
    // --device/--platform are supplied ONLY here, so this assertion holds on a machine rigbench
    // cannot identify (a Mac) as well as on real hardware. Everything before this point in
    // runGamerun has therefore accepted the argv; the refusal below is the probe recipe's
    // deliberate missing process_name, which is checked before any launch.
    const r = run([...args, '--device', 'contract-probe-device', '--platform', 'contract-probe-platform']);
    expect(`${r.stdout ?? ''}${r.stderr ?? ''}`).toMatch(/must declare platform process_name/);
    expect(r.status).toBe(1);
  });

  it('the cache-warmed variant is accepted too — --cache-warmed is a real flag, not a guess', () => {
    const warmed = buildGamerunArgs({
      recipeId: PROBE_RECIPE_ID,
      statusPath: join(dir, 'status-warm.json'),
      recipesDir: join(dir, 'recipes'),
      ladderPath: join(dir, 'ladder.yaml'),
      bundlesDir: join(dir, 'bundles'),
      storePath: join(dir, 'index.sqlite'),
      cacheWarmed: true,
    });
    const r = run([...warmed, '--device', 'd', '--platform', 'p']);
    expect(r.stderr ?? '').not.toMatch(/flag provided but not defined/);
    expect(r.status).not.toBe(2);
  });

  it('parses --uncap (the argv Loadkit builds for an uncapped run)', () => {
    const r = run([...args, '--uncap', '--device', 'contract-probe-device', '--platform', 'contract-probe-platform']);
    expect(r.stderr ?? '').not.toMatch(/flag provided but not defined/);
    expect(r.status).not.toBe(2);
  });

  // --- Negative controls: proof the assertions above can actually fail. ---------------------

  it('NEGATIVE CONTROL — the exact defect: dropping --ladder makes rigbench exit 2 immediately', () => {
    const r = run(withoutFlag(args, FLAG_LADDER));
    expect(r.status).toBe(2);
    expect(r.stderr ?? '').toMatch(/--ladder is required/);
  });

  it('NEGATIVE CONTROL — an unknown flag is rejected, so "no unknown flags" is a real assertion', () => {
    const r = run([...args, '--definitely-not-a-rigbench-flag', 'x']);
    expect(r.status).toBe(2);
    expect(r.stderr ?? '').toMatch(/flag provided but not defined/);
  });
});

// The argv LoadKit's leftover-limiter restore runs (bench/limiter-restore.ts), against the real
// binary: with no journal it is a clean no-op, and a leftover journal is resolved and cleared.
describe.skipIf(RIGBENCH === null)('rigbench limiters restore accepts the argv LoadKit builds', () => {
  let dir: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'loadkit-rigbench-limiters-')); });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  const run = (argv: string[]) => spawnSync(RIGBENCH as string, argv, { encoding: 'utf8', timeout: 60_000, cwd: dir });

  it('exits 0 with no journal', () => {
    const r = run(limiterRestoreArgv(join(dir, 'index.sqlite')));
    expect(r.stderr ?? '').toBe('');
    expect(r.status).toBe(0);
  });

  it('resolves and clears a leftover journal', () => {
    const target = join(dir, 'dxvk.conf');
    const written = 'dxgi.syncInterval = 0\n';
    writeFileSync(target, written, 'utf8');
    const journal = join(dir, 'limiters-journal.json');
    writeFileSync(journal, JSON.stringify({
      run_id: 'contract', entries: [{ path: target, written_sha256: createHash('sha256').update(written).digest('hex') }],
    }), 'utf8');
    const r = run(limiterRestoreArgv(join(dir, 'index.sqlite')));
    expect(r.status).toBe(0);
    expect(existsSync(target)).toBe(false); // it did not exist before the run
    expect(existsSync(journal)).toBe(false);
  });
});

// Runs everywhere, including CI with no binary: a skipped contract test must not read as a passing
// one. This keeps the reason for a skip visible in the report rather than silent.
describe('rigbench contract test availability', () => {
  it('reports whether a real rigbench binary was found', () => {
    if (RIGBENCH === null) {
      console.warn(
        '[loadkit] rigbench contract test SKIPPED — no rigbench binary. Set RIGBENCH_BIN=/path/to/rigbench to run it. ' +
        'This is the only test that validates the produced argv against real `gamerun`.',
      );
    }
    expect(RIGBENCH === null || typeof RIGBENCH === 'string').toBe(true);
  });
});
