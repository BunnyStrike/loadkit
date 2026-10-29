// The controller device suite's command line. It SSHes to a Steam Machine, installs a candidate
// Loadkit AppImage, runs the scenarios against it, and always puts the device back.
//
//   device-suite --device <alias> --appimage <path> [--override "<reason>"] [--force] [--only <ids,…>] [--no-upload]
//   device-suite --help
//
// `--only` takes scenario ids (handoff, crash, models, feel) and check-id prefixes (handoff.game.probe, feel.rapid);
// a run with it is partial, so it is never uploaded.
//
// Exit 0: pass (or fail with --override). 1: a blocking failure. 2: preflight refused, or the --appimage file does not exist. 3: runner error.
// Ctrl-C restores the device before exiting 3; a second Ctrl-C stops at once and leaves the restore
// to the helper's watchdog.
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cleanup, type CleanupResult } from './cleanup';
import { cliHooks, realDeps } from './cli-hooks';
import { DEFAULT_SCENARIO_TIMEOUT_MS, DEVICE, outputRoot, WATCHDOG_GRACE_MS, WATCHDOG_KEEPALIVE_MS, type RunContext, type RunExtras } from './context';
import { ChannelNotReachableError, createHelperClient, type HelperClient, type RestorePlan } from './helper-client';
import { deployHelperFiles, installCandidate, readAppLink, verifyUnchanged, type Installed } from './install';
import { addManualGame, PROBE_GAME_ID, probeGame, resetProbeLog } from './manual-games';
import { preflight } from './preflight';
import { blocking, CANDIDATE_UNCHANGED_CHECK, classify, type CheckResult, type KnownFailure } from './results';
import { filterResults, isScenarioFailure, malformedEntries, scenarioRuns, unknownEntries, unmatchedEntries } from './select';
import { scenarios as allScenarios, type Scenario } from './scenarios';
import { isLaunchTrip } from './scenarios/launch-safety';
import { createSsh, execOk, shq, type Ssh } from './ssh';
import { apiOrigin, readSuiteToken } from './upload';

export interface RunOptions {
  device: string;
  appimage: string;
  /** Why a failing run may still exit 0; recorded in the report. */
  override?: string;
  /** Ignore the recent-real-input check only. */
  force: boolean;
  only?: string[];
  noUpload: boolean;
}

export interface SuiteRun {
  runId: string;
  startedAt: number;
  finishedAt: number;
  device: string;
  appImage: { path: string; installedPath: string; sha256: string } | null;
  override?: string;
  results: CheckResult[];
  blocking: string[];
  /** Latency numbers and the skipped-models line the scenarios reported (`ctx.extras`). */
  latency?: RunExtras['latency'];
  skippedModelsReason?: RunExtras['skippedModelsReason'];
  /** Why the run stopped early (setup failure, channel not reachable, Ctrl-C), or null. */
  runnerError: string | null;
  cleanup: CleanupResult;
  exitCode: number;
}

export interface RunDeps {
  ssh: Ssh;
  /** Deploys the helper and starts it. */
  startHelper(ssh: Ssh): Promise<HelperClient>;
  clock: { now(): number; sleep(ms: number): Promise<void> };
  scenarios: Scenario[];
  knownFailures: KnownFailure[];
  outputRoot: string;
  /** Aborted by Ctrl-C. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  hooks?: {
    /** Check ids that were flaky last run; empty when offline or with `--no-upload`. */
    previousFlaky?: () => Promise<string[]>;
    report?: (summary: SuiteRun) => Promise<void>;
    upload?: (summary: SuiteRun) => Promise<void>;
  };
}

class Interrupted extends Error {
  constructor() {
    super('interrupted');
  }
}

class ScenarioTimeout extends Error {
  constructor(readonly ms: number) {
    super(`scenario timed out after ${ms}ms`);
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A scenario's view of the helper and the device, which stops working once the runner has given up on
 * the scenario (Ctrl-C or timeout): the scenario's promise cannot be cancelled, but whatever it still
 * tries after that must not start Loadkit or a game again behind cleanup's back.
 */
function gated(ctx: RunContext): { ctx: RunContext; close: () => void } {
  let open = true;
  const guard = <T>(fn: () => T): T => {
    if (!open) throw new Error('the runner has stopped this scenario');
    return fn();
  };
  const h: HelperClient = {
    request: async (op, args, timeoutMs) => guard(() => ctx.h.request(op, args, timeoutMs)),
    events: (kind) => ctx.h.events(kind),
    channelLog: () => ctx.h.channelLog(),
    close: async () => guard(() => ctx.h.close()),
  };
  const ssh: Ssh = {
    exec: async (cmd, opts) => guard(() => ctx.ssh.exec(cmd, opts)),
    copy: async (local, remote, opts) => guard(() => ctx.ssh.copy(local, remote, opts)),
    spawn: (cmd) => guard(() => ctx.ssh.spawn(cmd)),
  };
  return { ctx: { ...ctx, h, ssh }, close: () => void (open = false) };
}

/** Takes the lock only if nobody has it: with `noclobber`, the redirect fails when the file exists. */
async function acquireLock(ssh: Ssh): Promise<boolean> {
  const r = await ssh.exec(`set -o noclobber; echo "device-suite runner" > ${shq(DEVICE.lockFile)}`);
  return r.code === 0;
}

/** Empty with `--no-upload` or when the lookup fails (offline): a missing history only makes the run less strict. */
async function lookUpPreviousFlaky(opts: RunOptions, deps: RunDeps): Promise<string[]> {
  const lookup = deps.hooks?.previousFlaky;
  if (!lookup || opts.noUpload) return [];
  try {
    return await lookup();
  } catch (e) {
    (deps.log ?? console.log)(`previous flaky lookup failed, continuing without it: ${message(e)}`);
    return [];
  }
}

/**
 * Decides each check's final status from its first run and its rerun. Only a `fail` that was rerun and a `pass` are
 * decided here (`classify`); skipped and the scenario's own error results stay as they are. A launch caught on the rerun
 * fails its check whatever the first run said: some scenarios rerun every check, not only the failing ones, and a press
 * that launched a game is never excused by an earlier pass or a known-failures listing.
 */
export function settle(first: CheckResult[], rerun: CheckResult[], rerunError: string | null, known: KnownFailure[]): CheckResult[] {
  const settled = first.map((r) => {
    const again = rerun.find((x) => x.id === r.id);
    if (again && isLaunchTrip(again)) {
      const before = r.status === 'pass' ? 'passed' : r.status === 'fail' ? `failed (${r.detail})` : `was ${r.status}`;
      return { ...again, detail: `${before} on the first run; on rerun: ${again.detail}` };
    }
    if (r.status === 'pass') {
      const status = classify(true, null, known, r.id);
      return status === 'pass' ? r : { ...r, status, detail: `${r.detail} (it is listed in known-failures.json and passed: remove it from the list)` };
    }
    if (r.status !== 'fail' || isScenarioFailure(r.id) || isLaunchTrip(r)) return r;
    const status = classify(false, again?.status === 'pass', known, r.id);
    if (status === 'flaky') {
      return { ...again!, status, detail: `failed on the first run (${r.detail}) and passed on rerun`, evidence: r.evidence ?? again!.evidence };
    }
    const why = again ? `failed again on rerun: ${again.detail}` : rerunError !== null ? `the rerun did not finish: ${rerunError}` : 'it was not rerun';
    return { ...r, status, detail: `${r.detail}; ${why}`, evidence: r.evidence ?? again?.evidence };
  });
  const unseen = rerun.filter((x) => isLaunchTrip(x) && !first.some((r) => r.id === x.id));
  return [...settled, ...unseen];
}

const runIdOf = (ms: number) => new Date(ms).toISOString().replace(/:/g, '-').replace(/\.\d+Z$/, 'Z');

export async function runSuite(opts: RunOptions, deps: RunDeps): Promise<number> {
  const log = deps.log ?? console.log;

  const malformed = malformedEntries(opts.only);
  if (malformed.length > 0) {
    log(`runner error: malformed --only entry: ${malformed.map((e) => JSON.stringify(e)).join(', ')}`);
    return 3;
  }
  const unknown = unknownEntries(opts.only, deps.scenarios.map((s) => s.id));
  if (unknown.length > 0) {
    log(`runner error: unknown scenario: ${unknown.join(', ')}`);
    return 3;
  }
  const selected = deps.scenarios.filter((s) => scenarioRuns(opts.only, s.id));

  let h: HelperClient;
  let helperStartedAt: number;
  try {
    h = await deps.startHelper(deps.ssh);
    helperStartedAt = deps.clock.now();
  } catch (e) {
    log(`runner error: ${message(e)}`);
    return 3;
  }
  try {
    const previousFlaky = await lookUpPreviousFlaky(opts, deps);
    const pre = await preflight(h, { force: opts.force, ssh: deps.ssh, outputRoot: deps.outputRoot, clock: deps.clock,
      helperStartedAt,
      onWait: (ms) => log(`preflight: watching the real controllers for ${Math.ceil(ms / 1000)} s more before the first press`),
    });
    if (!pre.ok) {
      log(`preflight refused: ${pre.reason}`);
      return 2;
    }
    for (const note of pre.notes ?? []) log(`preflight: ${note}`);
    const linkTarget = await readAppLink(deps.ssh);
    // Taken right after preflight: nothing before this point changed the device, so refusing needs no cleanup.
    if (!(await acquireLock(deps.ssh))) {
      log(`preflight refused: another run took ${DEVICE.lockFile}`);
      return 2;
    }
    return await runLocked(h, opts, deps, { selected, previousFlaky, realPads: pre.realPads, linkTarget });
  } catch (e) {
    log(`runner error: ${message(e)}`);
    return 3;
  } finally {
    await h.close().catch(() => {});
  }
}

/** Everything after the lock is taken: whatever happens, cleanup runs before this returns. */
async function runLocked(
  h: HelperClient,
  opts: RunOptions,
  deps: RunDeps,
  run: { selected: Scenario[]; previousFlaky: string[]; realPads: RunContext['realPads']; linkTarget: string },
): Promise<number> {
  const log = deps.log ?? console.log;
  const hooks = deps.hooks ?? {};
  const startedAt = deps.clock.now();
  const runId = runIdOf(startedAt);
  const artifactsDir = join(deps.outputRoot, runId);
  const plan: RestorePlan = {
    linkTarget: run.linkTarget,
    flagFile: DEVICE.flagFile,
    noLaunchFile: DEVICE.noLaunchFile,
    manualGamesFile: DEVICE.manualGamesFile,
    probeGameId: PROBE_GAME_ID,
    lockFile: DEVICE.lockFile,
  };

  const results: CheckResult[] = [];
  let runnerError: string | null = null;
  let installed: Installed | null = null;
  const extras: RunExtras = {};
  let keepalive: NodeJS.Timeout | undefined;

  const signal = deps.signal;
  const interrupted = new Promise<never>((_, reject) => {
    if (signal?.aborted) reject(new Interrupted());
    else signal?.addEventListener('abort', () => reject(new Interrupted()), { once: true });
  });
  interrupted.catch(() => {}); // only raced while a scenario runs
  // Setup steps are not abandoned half-way (an install cut short could repoint the link after cleanup
  // restored it); the run stops at the next step boundary instead.
  const checkpoint = () => {
    if (signal?.aborted) throw new Interrupted();
  };

  try {
    // Armed before anything on the device changes, so a runner that dies at any point is restored.
    const arm = () => h.request('watchdog.arm', { restore: plan, graceMs: WATCHDOG_GRACE_MS });
    await arm();
    keepalive = setInterval(() => {
      arm().catch((e) => log(`watchdog keepalive failed: ${message(e)}`));
    }, WATCHDOG_KEEPALIVE_MS);
    keepalive.unref();

    checkpoint();
    mkdirSync(artifactsDir, { recursive: true });
    // The flag holds this boot's id: Loadkit honours it only while it does, so one left by a power cut or a crash is no flag.
    await execOk(deps.ssh, `mkdir -p ${shq(DEVICE.userData)} && cat ${shq(DEVICE.bootIdFile)} > ${shq(plan.flagFile)}`);
    checkpoint();
    await addManualGame(deps.ssh, plan.manualGamesFile, probeGame());
    await resetProbeLog(deps.ssh);
    checkpoint();
    installed = await installCandidate(deps.ssh, opts.appimage);
    // The restore now also deletes this build; the plan object is the keepalive's too, so it goes on sending it.
    plan.installedPath = installed.installedPath;
    await arm();
    checkpoint();

    // Which fake-pad models Steam wraps: the helper owns the model table, so it says. The first is the one
    // scenarios use wherever "a model Steam does take" is needed.
    const { steamModels } = await h.request<{ steamModels: string[] }>('models.info');
    checkpoint();
    const baseCtx: RunContext = {
      h,
      ssh: deps.ssh,
      tag: 'suite',
      steamModel: steamModels[0] ?? null,
      steamModels,
      knownFailures: deps.knownFailures,
      previousFlaky: run.previousFlaky,
      artifactsDir,
      realPads: run.realPads,
      // One object for the whole run: each scenario's gated view copies the reference.
      extras,
      only: opts.only,
    };
    // Every scenario runs once; a scenario with failing checks then runs once more, asked for just those ids (only handoffs narrows:
    // the others run every check again, which `settle` reads for launch trips), and the two outcomes decide pass / flaky / fail /
    // known-fail / fixed.
    const attempt = async (scenario: Scenario, only: readonly string[] | undefined): Promise<CheckResult[]> => {
      const view = gated({ ...baseCtx, only });
      const timeoutMs = scenario.timeoutMs ?? DEFAULT_SCENARIO_TIMEOUT_MS;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ScenarioTimeout(timeoutMs)), timeoutMs);
      });
      timedOut.catch(() => {}); // only raced below
      try {
        return filterResults(opts.only, await Promise.race([scenario.run(view.ctx), interrupted, timedOut]));
      } finally {
        clearTimeout(timer);
        view.close();
        // Models and feel hold the launch lock around their presses and clear it themselves; one that timed out or died cannot,
        // and its late requests are refused now. Every later scenario launches games on purpose, so none may start with it set.
        await h.request('nolaunch.clear').catch((e) => log(`could not clear the no-launch lock: ${message(e)}`));
      }
    };
    // These two end the run: Ctrl-C, and a candidate whose channel never opened (every later check would fail the same way).
    const fatal = (e: unknown) => e instanceof Interrupted || e instanceof ChannelNotReachableError;
    for (const scenario of run.selected) {
      checkpoint();
      let first: CheckResult[];
      try {
        first = await attempt(scenario, baseCtx.only);
      } catch (e) {
        if (fatal(e)) throw e;
        const timeout = e instanceof ScenarioTimeout;
        results.push({
          id: `${scenario.id}.${timeout ? 'timeout' : 'error'}`,
          scenario: scenario.id,
          status: 'fail',
          detail: message(e),
        });
        continue;
      }
      const failing = first.filter((r) => r.status === 'fail' && !isScenarioFailure(r.id)).map((r) => r.id);
      let rerun: CheckResult[] = [];
      let rerunError: string | null = null;
      if (failing.length > 0 && !first.some(isLaunchTrip)) {
        checkpoint();
        log(`rerunning ${failing.length} failed check${failing.length === 1 ? '' : 's'} of ${scenario.id}: ${failing.join(', ')}`);
        try {
          rerun = await attempt(scenario, failing);
        } catch (e) {
          if (fatal(e)) throw e;
          rerunError = message(e);
        }
      }
      results.push(...settle(first, rerun, rerunError, deps.knownFailures));
    }
    if (!(await verifyUnchanged(deps.ssh, installed))) {
      results.push({
        id: CANDIDATE_UNCHANGED_CHECK,
        scenario: 'suite',
        status: 'fail',
        detail: `the installed AppImage ${installed.installedPath} changed during the run`,
      });
    }
    // A mistyped prefix would otherwise be a quiet pass with nothing checked.
    const unmatched = unmatchedEntries(opts.only, results, run.selected.map((s) => s.id));
    if (unmatched.length > 0) throw new Error(`--only matched no check: ${unmatched.join(', ')}`);
  } catch (e) {
    runnerError = message(e);
  } finally {
    if (keepalive) clearInterval(keepalive);
  }

  const cleaned = await cleanup(h, deps.ssh, plan);

  const failing = blocking(results, run.previousFlaky);
  // A candidate that changed under the run means nothing that ran can be trusted: like a runner error, no override excuses it.
  const unsound = runnerError !== null || !cleaned.ok || failing.includes(CANDIDATE_UNCHANGED_CHECK);
  const exitCode = unsound ? 3 : failing.length > 0 && !opts.override ? 1 : 0;
  const summary: SuiteRun = {
    runId,
    startedAt,
    finishedAt: deps.clock.now(),
    device: opts.device,
    appImage: installed ? { path: opts.appimage, installedPath: installed.installedPath, sha256: installed.sha256 } : null,
    override: opts.override,
    results,
    blocking: failing,
    latency: extras.latency,
    skippedModelsReason: extras.skippedModelsReason,
    runnerError,
    cleanup: cleaned,
    exitCode,
  };

  for (const r of results) log(`${r.status.padEnd(10)} ${r.id}  ${r.detail}`);
  if (runnerError !== null) log(`runner error: ${runnerError}`);
  for (const s of cleaned.steps.filter((s) => !s.ok)) log(`cleanup step failed: ${s.name}: ${s.error ?? ''}`);
  for (const status of ['flaky', 'known-fail', 'fixed'] as const) {
    const ids = results.filter((r) => r.status === status).map((r) => r.id);
    if (ids.length > 0) log(`${status}${status === 'fixed' ? ' (remove from known-failures.json)' : ''}: ${ids.join(', ')}`);
  }
  if (failing.length > 0) log(`blocking: ${failing.join(', ')}${opts.override ? ` (override: ${opts.override})` : ''}`);

  for (const [name, hook] of [['report', hooks.report], ['upload', opts.noUpload ? undefined : hooks.upload]] as const) {
    try {
      await hook?.(summary);
    } catch (e) {
      log(`${name} failed: ${message(e)}`);
    }
  }
  return exitCode;
}

const USAGE = [
  'usage: device-suite --device <alias> --appimage <path> [--override "<reason>"] [--force] [--only <ids,…>] [--no-upload]',
  '       device-suite --help',
  '--only takes scenario ids (handoff, crash, models, feel) or check-id prefixes (e.g. handoff.launch,handoff.game.probe); a run with it is never uploaded.',
].join('\n');

/** `--help` asked for the usage: not a failure. */
export class HelpRequested extends Error {
  constructor() {
    super(USAGE);
  }
}

/** The AppImage named on the command line is not a file. The run has not started: nothing was touched. */
export class AppImageNotFound extends Error {
  constructor(readonly given: string, readonly looked: string) {
    super(
      `--appimage ${given}: no such file ${looked}. ` +
        'A relative path is taken from the directory you ran pnpm in (' +
        'pnpm runs the script from the package folder, so the runner uses pnpm\'s INIT_CWD); an absolute path works from anywhere.',
    );
    this.name = 'AppImageNotFound';
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** `env`, `cwd` and `exists` are for tests. */
export function parseCliArgs(argv: string[], deps: { env?: Record<string, string | undefined>; cwd?: string; exists?: (path: string) => boolean } = {}): RunOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      device: { type: 'string' },
      appimage: { type: 'string' },
      override: { type: 'string' },
      force: { type: 'boolean', default: false },
      only: { type: 'string' },
      'no-upload': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  if (values.help) throw new HelpRequested();
  if (values.only !== undefined) {
    const entries = values.only.split(',').map((id) => id.trim()).filter(Boolean);
    if (entries.length === 0) throw new Error('--only needs at least one scenario id or check-id prefix');
    const bad = malformedEntries(entries);
    if (bad.length > 0) throw new Error(`--only entry is not a scenario id or check-id prefix: ${bad.join(', ')}`);
  }
  if (!values.device) throw new Error('--device <alias> is required');
  if (!values.appimage) throw new Error('--appimage <path> is required');
  // `pnpm --filter <pkg> <script>` runs the script with the package folder as its cwd; INIT_CWD is where the person typed it.
  const base = (deps.env ?? process.env).INIT_CWD || deps.cwd || process.cwd();
  const appimage = resolve(base, values.appimage);
  if (!(deps.exists ?? isFile)(appimage)) throw new AppImageNotFound(values.appimage, appimage);
  return {
    device: values.device,
    appimage,
    override: values.override,
    force: values.force ?? false,
    only: values.only?.split(',').map((id) => id.trim()).filter(Boolean),
    noUpload: values['no-upload'] ?? false,
  };
}

async function startHelperOnDevice(ssh: Ssh): Promise<HelperClient> {
  await deployHelperFiles(ssh);
  return createHelperClient(ssh.spawn(`python3 -I ${shq(DEVICE.helperEntry)}`));
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let opts: RunOptions;
  try {
    opts = parseCliArgs(argv);
  } catch (e) {
    if (e instanceof HelpRequested) {
      console.log(USAGE);
      return 0;
    }
    if (e instanceof AppImageNotFound) {
      console.error(e.message);
      return 2;
    }
    console.error(`${message(e)}\n${USAGE}`);
    return 3;
  }
  const controller = new AbortController();
  process.once('SIGINT', () => {
    console.error('interrupted: restoring the device (press Ctrl-C again to stop at once; the device then restores itself)');
    controller.abort();
  });
  const knownFailures = JSON.parse(readFileSync(new URL('../known-failures.json', import.meta.url), 'utf8')) as KnownFailure[];
  // A hung connection must not hold the command line open after the device is already restored.
  const fetchWithTimeout: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const root = outputRoot();
  return runSuite(opts, {
    ssh: createSsh(opts.device),
    startHelper: startHelperOnDevice,
    clock: { now: () => Date.now(), sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)) },
    scenarios: allScenarios,
    knownFailures,
    outputRoot: root,
    signal: controller.signal,
    hooks: cliHooks(opts, {
      api: { fetch: fetchWithTimeout, token: readSuiteToken(), apiOrigin: apiOrigin() },
      outputRoot: root,
      log: console.log,
      ...realDeps,
    }),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(message(e));
      process.exit(3);
    },
  );
}
