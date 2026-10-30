// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEVICE, WATCHDOG_KEEPALIVE_MS } from './context';
import { connectChannel } from './helper-client';
import { AppImageNotFound, HelpRequested, main, parseCliArgs, runSuite, type RunDeps, type RunOptions, type SuiteRun } from './main';
import { PROBE_LOG, probeGame } from './manual-games';
import type { CheckResult } from './results';
import type { Scenario } from './scenarios';
import { FAKE_BOOT_ID, fakeDevice, fakeHelper, type OpHandler } from './test-support';

const STEAM = '/home/deck/.local/share/Steam';
const original = '/home/deck/Applications/Loadkit-0.1.57-x86_64.AppImage';
const mine = { id: 'mine', name: 'Mine', exec: '/bin/true' };
const pass = (id: string, scenario = 'S'): CheckResult => ({ id, scenario, status: 'pass', detail: 'ok' });
const fail = (id: string): CheckResult => ({ id, scenario: 'S', status: 'fail', detail: 'nope' });
const scenario = (id: string, run: Scenario['run']): Scenario => ({ id, title: id, run });

afterEach(() => vi.useRealTimers());

function setup(over: { scenarios?: Scenario[]; helper?: Record<string, OpHandler>; deps?: Partial<RunDeps>; opts?: Partial<RunOptions> } = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'device-suite-main-'));
  const outputRoot = join(parent, 'loadkit-device-suite');
  const appimage = join(parent, 'Loadkit-0.1.58-x86_64.AppImage');
  writeFileSync(appimage, 'candidate-bytes');
  const device = fakeDevice({
    files: {
      [original]: 'old',
      [`${STEAM}/steamapps/appmanifest_70.acf`]: '',
      [`${STEAM}/steamapps/common/Half-Life/Hunger/liblist.gam`]: '',
      [`${DEVICE.helperDir}/probe_game.py`]: '',
      [DEVICE.manualGamesFile]: JSON.stringify([mine]),
    },
    links: { [DEVICE.appLink]: original },
  });
  const helper = fakeHelper(over.helper);
  const log: string[] = [];
  const reports: SuiteRun[] = [];
  const uploads: SuiteRun[] = [];
  let started = 0;
  const deps: RunDeps = {
    ssh: device.ssh,
    startHelper: async () => (started++, helper),
    clock: { now: () => Date.UTC(2026, 9, 28, 12, 0, 0), sleep: async () => {} },
    scenarios: over.scenarios ?? [],
    knownFailures: [],
    outputRoot,
    log: (line) => log.push(line),
    ...over.deps,
    hooks: {
      report: async (s) => void reports.push(s),
      upload: async (s) => void uploads.push(s),
      ...over.deps?.hooks,
    },
  };
  const opts: RunOptions = { device: 'dev', appimage, force: false, noUpload: false, ...over.opts };
  return { device, helper, deps, opts, log, reports, uploads, outputRoot, helperStarts: () => started, run: () => runSuite(opts, deps) };
}
type Setup = ReturnType<typeof setup>;
const deviceRestored = (s: Setup) => {
  expect(s.device.links.get(DEVICE.appLink)).toBe(original);
  expect(s.device.files.has(DEVICE.flagFile)).toBe(false);
  expect(s.device.files.has(DEVICE.noLaunchFile)).toBe(false);
  expect(JSON.parse(s.device.files.get(DEVICE.manualGamesFile)!)).toEqual([mine]);
  expect(s.device.files.has(DEVICE.lockFile)).toBe(false);
  expect(s.device.files.has(DEVICE.linkRecord)).toBe(false);
  expect([...s.device.files.keys()].filter((p) => p.includes('-suite-'))).toEqual([]);
  expect(s.helper.calls.map((c) => c.op)).toContain('watchdog.disarm');
  expect(s.helper.closed).toBe(true);
};

it('starts the scenarios with an empty probe log: lines from an earlier boot are on another clock', async () => {
  let during: string | undefined;
  const s = setup({ scenarios: [scenario('one', async () => ((during = s.device.files.get(PROBE_LOG)), [pass('one.a', 'one')]))] });
  s.device.files.set(PROBE_LOG, '{"at": 1.5, "button": "a", "instance": 1}\n');
  expect(await s.run()).toBe(0);
  expect(during).toBe('');
});

it('runs lock, preflight, flag, probe game, install, watchdog, scenarios, check, cleanup, report, upload', async () => {
  let during: Record<string, unknown> = {};
  const s = setup({
    scenarios: [
      scenario('one', async (ctx) => {
        during = {
          lock: s.device.files.has(DEVICE.lockFile),
          flag: s.device.files.has(DEVICE.flagFile),
          probe: JSON.parse(s.device.files.get(DEVICE.manualGamesFile)!),
          link: s.device.links.get(DEVICE.appLink),
          armed: s.helper.calls.find((c) => c.op === 'watchdog.arm')?.args,
          ctx: { tag: ctx.tag, steamModel: ctx.steamModel, steamModels: ctx.steamModels, previousFlaky: ctx.previousFlaky, artifactsDir: ctx.artifactsDir },
        };
        return [pass('one.a', 'one')];
      }),
    ],
  });
  expect(await s.run()).toBe(0);
  expect(during).toMatchObject({
    lock: true,
    flag: true,
    probe: [mine, probeGame()],
    armed: { restore: { linkTarget: original, probeGameId: probeGame().id, lockFile: DEVICE.lockFile, flagFile: DEVICE.flagFile, noLaunchFile: DEVICE.noLaunchFile, manualGamesFile: DEVICE.manualGamesFile }, graceMs: 60_000 },
    ctx: { tag: 'suite', steamModel: 'xbox360', steamModels: ['xbox360', 'xboxone', 'ds4', 'switchpro', '8bitdo'], previousFlaky: [] },
  });
  expect(during.link).toMatch(/Loadkit-0\.1\.58-suite-[0-9a-f]{12}\.AppImage$/);
  expect((during.ctx as { artifactsDir: string }).artifactsDir.startsWith(s.outputRoot)).toBe(true);
  deviceRestored(s);
  expect(s.reports).toHaveLength(1);
  expect(s.reports[0]).toMatchObject({ exitCode: 0, device: 'dev', blocking: [], results: [pass('one.a', 'one')] });
  expect(s.reports[0]!.cleanup.ok).toBe(true);
  expect(s.uploads).toHaveLength(1);
});

it('the flag file holds the device\'s boot id while the scenarios run, and the link record names what the link was', async () => {
  let during: Record<string, unknown> = {};
  const s = setup({ scenarios: [scenario('one', async () => ((during = { flag: s.device.files.get(DEVICE.flagFile), record: s.device.files.get(DEVICE.linkRecord) }), [pass('one.a', 'one')]))] });
  expect(await s.run()).toBe(0);
  expect(during).toEqual({ flag: `${FAKE_BOOT_ID}\n`, record: original });
});

it('the watchdog is armed again with the suite build once it is installed, and the keepalive keeps sending it', async () => {
  const arms: { installedPath?: string }[] = [];
  const s = setup({
    helper: { 'watchdog.arm': (a) => (arms.push({ ...(a.restore as object) }), {}) },
    scenarios: [scenario('one', async () => [pass('one.a', 'one')])],
  });
  expect(await s.run()).toBe(0);
  expect(arms[0]!.installedPath).toBeUndefined();
  expect(arms.at(-1)!.installedPath).toMatch(/Loadkit-0\.1\.58-suite-[0-9a-f]{12}\.AppImage$/);
});

it('logs what preflight cleared from an earlier run', async () => {
  const s = setup();
  s.device.files.set(DEVICE.noLaunchFile, 'old-boot');
  expect(await s.run()).toBe(0);
  expect(s.log.join('\n')).toMatch(/preflight: removed a test-channel-no-launch flag file/);
});

it('what scenarios put in ctx.extras reaches the run, whichever scenario view wrote it', async () => {
  const latency = { loadkit: { n: 30, mean: 12, median: 12, p95: 14 }, steam: { n: 30, mean: 30, median: 30, p95: 33 } };
  const s = setup({
    scenarios: [
      scenario('one', async (ctx) => (ctx.extras.latency = latency, [pass('one.a', 'one')])),
      scenario('two', async (ctx) => (ctx.extras.skippedModelsReason = 'no fake pad Steam accepts: ds4', [pass('two.a', 'two')])),
    ],
  });
  expect(await s.run()).toBe(0);
  expect(s.reports[0]).toMatchObject({ latency, skippedModelsReason: 'no fake pad Steam accepts: ds4' });
});

it('--no-upload still writes the report but does not upload', async () => {
  const s = setup({ opts: { noUpload: true } });
  expect(await s.run()).toBe(0);
  expect(s.reports).toHaveLength(1);
  expect(s.uploads).toHaveLength(0);
});

it('takes the models Steam wraps from the helper, and the first one is the scenarios\' Steam model', async () => {
  let seen: { steamModel: string | null; steamModels?: string[] } | undefined;
  const s = setup({
    helper: { 'models.info': () => ({ steamModels: ['ds4', 'xbox360'] }) },
    scenarios: [scenario('one', async (ctx) => ((seen = { steamModel: ctx.steamModel, steamModels: ctx.steamModels }), [pass('one.a', 'one')]))],
  });
  expect(await s.run()).toBe(0);
  expect(seen).toEqual({ steamModel: 'ds4', steamModels: ['ds4', 'xbox360'] });
});

it('exits 2 and touches nothing when preflight refuses', async () => {
  const s = setup({
    scenarios: [scenario('one', async () => { throw new Error('must not run'); })],
    helper: { 'proc.find': (a) => ({ pids: String(a.pattern).includes('AppImage') ? [4242] : [] }) },
  });
  expect(await s.run()).toBe(2);
  expect(s.log.join('\n')).toContain('preflight refused: Loadkit is running');
  expect(s.device.files.has(DEVICE.lockFile)).toBe(false);
  expect(s.device.files.has(DEVICE.flagFile)).toBe(false);
  expect(s.device.links.get(DEVICE.appLink)).toBe(original);
  expect(s.helper.calls.map((c) => c.op)).not.toContain('watchdog.arm');
  expect(s.helper.calls.map((c) => c.op)).not.toContain('watchdog.disarm');
  expect(s.helper.closed).toBe(true);
  expect(s.reports).toHaveLength(0);
});

it('exits 2 and leaves another run\'s lock alone', async () => {
  const s = setup();
  s.device.files.set(DEVICE.lockFile, 'someone else');
  expect(await s.run()).toBe(2);
  expect(s.device.files.get(DEVICE.lockFile)).toBe('someone else');
  expect(s.log.join('\n')).toContain(DEVICE.lockFile);
});

it('exits 2 when the lock is taken between preflight and the run starting', async () => {
  const s = setup();
  const realExec = s.device.ssh.exec.bind(s.device.ssh);
  s.deps.ssh = {
    ...s.device.ssh,
    exec: async (cmd, o) => {
      if (cmd.includes('noclobber')) s.device.files.set(DEVICE.lockFile, 'raced');
      return realExec(cmd, o);
    },
  };
  expect(await s.run()).toBe(2);
  expect(s.device.files.get(DEVICE.lockFile)).toBe('raced');
  expect(s.helper.calls.map((c) => c.op)).not.toContain('watchdog.arm');
});

it('exits 1 on a blocking failure, and 0 with an override that is recorded', async () => {
  const scenarios = [scenario('one', async () => [pass('one.a'), fail('one.b')])];
  const blocked = setup({ scenarios });
  expect(await blocked.run()).toBe(1);
  expect(blocked.reports[0]!.blocking).toEqual(['one.b']);
  deviceRestored(blocked);
  const overridden = setup({ scenarios, opts: { override: 'known Mesa bug' } });
  expect(await overridden.run()).toBe(0);
  expect(overridden.reports[0]).toMatchObject({ override: 'known Mesa bug', blocking: ['one.b'], exitCode: 0 });
});

it('a flaky check blocks only when it was flaky last run too', async () => {
  const flaky: CheckResult = { id: 'one.f', scenario: 'S', status: 'flaky', detail: 'passed on rerun' };
  const scenarios = [scenario('one', async () => [flaky])];
  expect(await setup({ scenarios }).run()).toBe(0);
  const again = setup({ scenarios, deps: { hooks: { previousFlaky: async () => ['one.f'] } } });
  expect(await again.run()).toBe(1);
});

// ---- reruns and the flaky / known-fail / fixed statuses ----
/** A scenario whose checks follow `plan`: each run of the scenario takes the next outcome per check id ('pass' | 'fail'; the last one repeats). */
function scripted(id: string, plan: Record<string, ('pass' | 'fail')[]>, seen: (readonly string[] | undefined)[] = []): Scenario {
  const runs: Record<string, number> = {};
  return scenario(id, async (ctx) => {
    seen.push(ctx.only);
    return Object.entries(plan)
      .filter(([cid]) => ctx.only === undefined || ctx.only.some((o) => cid === o || cid.startsWith(`${o}.`)))
      .map(([cid, outcomes]) => {
        const n = runs[cid] ?? 0;
        runs[cid] = n + 1;
        const o = outcomes[Math.min(n, outcomes.length - 1)]!;
        return o === 'pass' ? pass(cid, id) : { ...fail(cid), scenario: id, detail: `failed run ${n + 1}` };
      });
  });
}
const statusesOf = (s: Setup) => Object.fromEntries(s.reports[0]!.results.map((r) => [r.id, r.status]));

it('reruns each failing check once, with just those ids; fail then pass is flaky and does not block', async () => {
  const seen: (readonly string[] | undefined)[] = [];
  const s = setup({ scenarios: [scripted('one', { 'one.a': ['pass'], 'one.b': ['fail', 'pass'] }, seen)] });
  expect(await s.run()).toBe(0);
  expect(seen).toEqual([undefined, ['one.b']]);
  expect(statusesOf(s)).toEqual({ 'one.a': 'pass', 'one.b': 'flaky' });
  const b = s.reports[0]!.results.find((r) => r.id === 'one.b')!;
  expect(b.detail).toMatch(/failed run 1/);
  expect(b.detail).toMatch(/passed on rerun/);
  expect(s.reports[0]!.blocking).toEqual([]);
  expect(s.log.join('\n')).toMatch(/flaky: one\.b/);
});

it('a check that fails twice fails, and is rerun only once', async () => {
  const seen: (readonly string[] | undefined)[] = [];
  const s = setup({ scenarios: [scripted('one', { 'one.b': ['fail'] }, seen)] });
  expect(await s.run()).toBe(1);
  expect(seen).toHaveLength(2);
  expect(statusesOf(s)).toEqual({ 'one.b': 'fail' });
  expect(s.reports[0]!.blocking).toEqual(['one.b']);
});

it('a flaky check that was also flaky last run blocks', async () => {
  const s = setup({
    scenarios: [scripted('one', { 'one.b': ['fail', 'pass'] })],
    deps: { hooks: { previousFlaky: async () => ['one.b'] } },
  });
  expect(await s.run()).toBe(1);
  expect(statusesOf(s)).toEqual({ 'one.b': 'flaky' });
  expect(s.reports[0]!.blocking).toEqual(['one.b']);
});

it('a listed check that fails is known-fail and does not block; a listed one that passes is fixed', async () => {
  const s = setup({
    scenarios: [scripted('one', { 'one.known': ['fail'], 'one.gone': ['pass'], 'one.new': ['pass'] })],
    deps: { knownFailures: [{ check: 'one.known', reason: 'r', ticket: 'T-1' }, { check: 'one.gone', reason: 'r', ticket: 'T-2' }] },
  });
  expect(await s.run()).toBe(0);
  expect(statusesOf(s)).toEqual({ 'one.known': 'known-fail', 'one.gone': 'fixed', 'one.new': 'pass' });
  expect(s.reports[0]!.blocking).toEqual([]);
  const log = s.log.join('\n');
  expect(log).toMatch(/known-fail: one\.known/);
  expect(log).toMatch(/fixed.*one\.gone/);
});

it('a scenario error or timeout is not rerun, and a throwing rerun leaves the check failed', async () => {
  const ran = vi.fn();
  const boom = scenario('boom', async () => (ran(), Promise.reject(new Error('helper timeout: focus.wait'))));
  let n = 0;
  const flakyThrow = scenario('t', async () => (n++ === 0 ? [fail('t.a')] : Promise.reject(new Error('rerun blew up'))));
  const s = setup({ scenarios: [boom, flakyThrow] });
  expect(await s.run()).toBe(1);
  expect(ran).toHaveBeenCalledTimes(1);
  expect(statusesOf(s)).toEqual({ 'boom.error': 'fail', 't.a': 'fail' });
  expect(s.reports[0]!.results.find((r) => r.id === 't.a')!.detail).toMatch(/rerun blew up/);
});

it('a real-pad failure is rerun like any other failure', async () => {
  let n = 0;
  const s = setup({ scenarios: [scenario('one', async () => [n++ === 0 ? { ...fail('one.a'), detail: 'a real pad was used during the measurement' } : pass('one.a')])] });
  expect(await s.run()).toBe(0);
  expect(statusesOf(s)).toEqual({ 'one.a': 'flaky' });
});

it('a launch the lock refused or the tripwire caught is never rerun', async () => {
  const ran = vi.fn();
  const tripped: CheckResult = { ...fail('one.a'), evidence: ['launch caught by the tripwire: a game started'] };
  const s = setup({ scenarios: [scenario('one', async () => (ran(), [tripped]))] });
  expect(await s.run()).toBe(1);
  expect(ran).toHaveBeenCalledTimes(1);
  expect(statusesOf(s)).toEqual({ 'one.a': 'fail' });
});

it('a launch caught on the rerun fails and blocks, even for a check that passed first or is listed', async () => {
  // Like crash, models and feel: the scenario ignores `only` and reruns every check.
  const tripped = (id: string): CheckResult => ({ ...fail(id), scenario: 'one', evidence: ['launch refused by the lock: launchGame'] });
  let n = 0;
  const s = setup({
    scenarios: [
      scenario('one', async () =>
        n++ === 0
          ? [pass('one.a', 'one'), fail('one.b'), fail('one.k')]
          : [tripped('one.a'), pass('one.b', 'one'), tripped('one.k'), tripped('one.new')],
      ),
    ],
    deps: { knownFailures: [{ check: 'one.k', reason: 'r', ticket: 'T-1' }] },
  });
  expect(await s.run()).toBe(1);
  expect(statusesOf(s)).toEqual({ 'one.a': 'fail', 'one.b': 'flaky', 'one.k': 'fail', 'one.new': 'fail' });
  const a = s.reports[0]!.results.find((r) => r.id === 'one.a')!;
  expect(a.detail).toMatch(/passed on the first run/);
  expect(a.evidence).toEqual(['launch refused by the lock: launchGame']);
  expect(s.reports[0]!.blocking).toEqual(expect.arrayContaining(['one.a', 'one.k', 'one.new']));
});

it('passing and skipped checks are not rerun', async () => {
  const seen: (readonly string[] | undefined)[] = [];
  const skipped: CheckResult = { id: 'one.s', scenario: 'one', status: 'skipped', detail: 'no fake pad Steam accepts' };
  const s = setup({ scenarios: [scenario('one', async (ctx) => (seen.push(ctx.only), [pass('one.a', 'one'), skipped]))] });
  expect(await s.run()).toBe(0);
  expect(seen).toEqual([undefined]);
  expect(statusesOf(s)).toEqual({ 'one.a': 'pass', 'one.s': 'skipped' });
});

it('--only runs just the named scenarios', async () => {
  const ran: string[] = [];
  const mk = (id: string) => scenario(id, async () => (ran.push(id), []));
  const s = setup({ scenarios: [mk('a'), mk('b'), mk('c')], opts: { only: ['c', 'a'] } });
  expect(await s.run()).toBe(0);
  expect(ran).toEqual(['a', 'c']);
});

it('--only accepts check-id prefixes: the scenario runs, and only the requested results are kept', async () => {
  const seen: (readonly string[] | undefined)[] = [];
  const result = (id: string): CheckResult => ({ id, scenario: id.split('.')[0]!, status: 'pass', detail: '' });
  const hand = scenario('handoff', async (ctx) => (seen.push(ctx.only), [result('handoff.launch'), result('handoff.quitLoadkit')]));
  const feelS = scenario('feel', async () => [result('feel.rapid'), result('feel.repeat')]);
  const crashS = scenario('crash', async () => [result('crash.replug')]);
  let reported: SuiteRun | undefined;
  const s = setup({
    scenarios: [hand, feelS, crashS],
    opts: { only: ['handoff.launch', 'feel.rapid'] },
    deps: { hooks: { report: async (r) => void (reported = r) } },
  });
  expect(await s.run()).toBe(0);
  expect(reported?.results.map((r) => r.id)).toEqual(['handoff.launch', 'feel.rapid']);
  expect(seen).toEqual([['handoff.launch', 'feel.rapid']]);
});

it('a scenario that fails keeps its error result even when --only names a prefix', async () => {
  const boom = scenario('handoff', async () => {
    throw new Error('boom');
  });
  let reported: SuiteRun | undefined;
  const s = setup({ scenarios: [boom], opts: { only: ['handoff.launch'] }, deps: { hooks: { report: async (r) => void (reported = r) } } });
  expect(await s.run()).toBe(1);
  expect(reported?.results.map((r) => r.id)).toEqual(['handoff.error']);
});

it('an --only prefix under no scenario is a runner error before anything is started', async () => {
  const s = setup({ scenarios: [scenario('a', async () => [])], opts: { only: ['a.x', 'b.y'] } });
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('unknown scenario: b.y');
  expect(s.helperStarts()).toBe(0);
});

it('an --only prefix that matches no check exits 3 with a clear message, after the run, with the device cleaned up', async () => {
  const hand = scenario('handoff', async () => [pass('handoff.launch', 'handoff')]);
  const s = setup({ scenarios: [hand], opts: { only: ['handoff.lanch'] } });
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('--only matched no check: handoff.lanch');
});

it('a good prefix next to a mistyped one still runs, and is still exit 3', async () => {
  const hand = scenario('handoff', async () => [pass('handoff.launch', 'handoff')]);
  const s = setup({ scenarios: [hand], opts: { only: ['handoff.launch', 'handoff.gamme'] } });
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('--only matched no check: handoff.gamme');
});

it('empty or malformed --only entries are refused before anything is started', async () => {
  expect(() => parseCliArgs(['--device', 'd', '--appimage', 'a', '--only', ''])).toThrow('--only needs');
  expect(() => parseCliArgs(['--device', 'd', '--appimage', 'a', '--only', ' , '])).toThrow('--only needs');
  expect(() => parseCliArgs(['--device', 'd', '--appimage', 'a', '--only', 'handoff.'])).toThrow('handoff.');
  const s = setup({ scenarios: [scenario('handoff', async () => [])], opts: { only: ['handoff.'] } });
  expect(await s.run()).toBe(3);
  expect(s.helperStarts()).toBe(0);
});

it('--help prints the usage and exits 0 without needing the other flags', async () => {
  const out: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(String(line)));
  try {
    expect(await main(['--help'])).toBe(0);
    expect(await main(['-h'])).toBe(0);
  } finally {
    spy.mockRestore();
  }
  expect(out.join('\n')).toMatch(/usage: device-suite --device/);
  expect(out.join('\n')).toMatch(/--only/);
  expect(() => parseCliArgs(['--help'])).toThrow(HelpRequested);
});

it('an unknown --only id is a runner error before anything is started', async () => {
  const s = setup({ scenarios: [scenario('a', async () => [])], opts: { only: ['a', 'zzz'] } });
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('unknown scenario: zzz');
  expect(s.helperStarts()).toBe(0);
});

it('a scenario that throws becomes a failing check and the next scenario still runs', async () => {
  const s = setup({
    scenarios: [
      scenario('boom', async () => { throw new Error('helper timeout: focus.wait'); }),
      scenario('next', async () => [pass('next.a')]),
    ],
  });
  expect(await s.run()).toBe(1);
  const results = s.reports[0]!.results;
  expect(results[0]).toMatchObject({ id: 'boom.error', scenario: 'boom', status: 'fail', detail: 'helper timeout: focus.wait' });
  expect(results[1]!.id).toBe('next.a');
  deviceRestored(s);
});

it('channel not reachable fails the run fast with that message', async () => {
  const ranSecond = vi.fn();
  const s = setup({
    helper: { 'channel.connect': () => { throw new Error('test channel not reachable'); } },
    scenarios: [
      scenario('first', async (ctx) => (await connectChannel(ctx.h), [pass('first.a')])),
      scenario('second', async () => (ranSecond(), [])),
    ],
  });
  expect(await s.run()).toBe(3);
  expect(ranSecond).not.toHaveBeenCalled();
  expect(s.log.join('\n')).toContain('test channel not reachable');
  deviceRestored(s);
});

it('SIGINT during a scenario runs cleanup, then exits 3', async () => {
  const controller = new AbortController();
  let inScenario!: () => void;
  const reached = new Promise<void>((r) => (inScenario = r));
  const s = setup({
    deps: { signal: controller.signal },
    scenarios: [scenario('stuck', async () => (inScenario(), new Promise<CheckResult[]>(() => {})))],
  });
  const running = s.run();
  await reached;
  controller.abort();
  expect(await running).toBe(3);
  expect(s.log.join('\n')).toContain('interrupted');
  deviceRestored(s);
  expect(s.reports[0]!.exitCode).toBe(3);
});

it('SIGINT between the lock and the first watchdog arm still restores the device and drops the lock', async () => {
  const controller = new AbortController();
  const ran = vi.fn();
  const s = setup({
    deps: { signal: controller.signal },
    scenarios: [scenario('a', async () => (ran(), []))],
    helper: { 'watchdog.arm': () => (controller.abort(), {}) },
  });
  expect(await s.run()).toBe(3);
  expect(ran).not.toHaveBeenCalled();
  deviceRestored(s);
});

it('after Ctrl-C an abandoned scenario can no longer reach the helper or the device', async () => {
  const controller = new AbortController();
  let inScenario!: () => void;
  const reached = new Promise<void>((r) => (inScenario = r));
  let wake!: () => void;
  const later = new Promise<void>((r) => (wake = r));
  const attempts: string[] = [];
  const s = setup({
    deps: { signal: controller.signal },
    scenarios: [
      scenario('stuck', async (ctx) => {
        inScenario();
        await later;
        // The scenario carries on after cleanup, trying to start Loadkit again.
        for (const attempt of [() => ctx.h.request('steam.url', { url: 'steam://x' }), () => ctx.ssh.exec('echo restart')]) {
          attempts.push(await Promise.resolve().then(attempt).then(() => 'reached', (e: Error) => e.message));
        }
        return [];
      }),
    ],
  });
  const running = s.run();
  await reached;
  controller.abort();
  expect(await running).toBe(3);
  const helperCalls = s.helper.calls.length;
  const commands = s.device.commands.length;
  wake();
  await vi.waitFor(() => expect(attempts).toHaveLength(2));
  expect(attempts).toEqual(['the runner has stopped this scenario', 'the runner has stopped this scenario']);
  expect(s.helper.calls).toHaveLength(helperCalls);
  expect(s.device.commands).toHaveLength(commands);
});

it('a scenario that never finishes fails with <id>.timeout and the run goes on to the next and to cleanup', async () => {
  let wake!: () => void;
  const later = new Promise<void>((r) => (wake = r));
  let afterTimeout = '';
  const stuck: Scenario = {
    id: 'stuck',
    title: 'stuck',
    timeoutMs: 30,
    run: async (ctx) => {
      await later;
      afterTimeout = await ctx.h.request('proc.find', {}).then(() => 'reached', (e: Error) => e.message);
      return [];
    },
  };
  const s = setup({ scenarios: [stuck, scenario('next', async () => [pass('next.a')])] });
  expect(await s.run()).toBe(1);
  expect(s.reports[0]!.results.map((r) => [r.id, r.status])).toEqual([['stuck.timeout', 'fail'], ['next.a', 'pass']]);
  expect(s.reports[0]!.results[0]!.detail).toBe('scenario timed out after 30ms');
  deviceRestored(s);
  wake();
  await vi.waitFor(() => expect(afterTimeout).not.toBe(''));
  expect(afterTimeout).toBe('the runner has stopped this scenario');
});

it('a scenario that timed out holding the launch lock cannot leave it set for the next one: the runner clears it after every scenario', async () => {
  let locked = false;
  let lockWhenNextRan: boolean | null = null;
  const stuck: Scenario = {
    id: 'stuck',
    title: 'stuck',
    timeoutMs: 30,
    run: async (ctx) => {
      await ctx.h.request('nolaunch.set');
      await new Promise(() => {});
      return [];
    },
  };
  const s = setup({
    scenarios: [stuck, scenario('next', async () => ((lockWhenNextRan = locked), [pass('next.a')]))],
    helper: { 'nolaunch.set': () => ((locked = true), {}), 'nolaunch.clear': () => ((locked = false), {}) },
  });
  expect(await s.run()).toBe(1);
  expect(lockWhenNextRan).toBe(false);
  expect(locked).toBe(false);
});

it('a scenario gets ten minutes unless it asks for another time', async () => {
  const timers: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => (timers.push(ms ?? 0), realSetTimeout(fn, 0))) as typeof setTimeout);
  const s = setup({ scenarios: [scenario('a', async () => []), { ...scenario('b', async () => []), timeoutMs: 1234 }] });
  await s.run();
  spy.mockRestore();
  expect(timers).toContain(600_000);
  expect(timers).toContain(1234);
});

it('a failing previous-flaky lookup is treated as empty and the run goes on', async () => {
  const s = setup({
    scenarios: [scenario('a', async (ctx) => [pass(`prev:${ctx.previousFlaky.length}`)])],
    deps: { hooks: { previousFlaky: async () => { throw new Error('offline'); } } },
  });
  expect(await s.run()).toBe(0);
  expect(s.log.join('\n')).toContain('previous flaky lookup failed');
  expect(s.reports[0]!.results[0]!.id).toBe('prev:0');
});

it('--no-upload does not ask for the previous run at all', async () => {
  const lookup = vi.fn(async () => ['x']);
  const s = setup({ opts: { noUpload: true }, deps: { hooks: { previousFlaky: lookup } } });
  expect(await s.run()).toBe(0);
  expect(lookup).not.toHaveBeenCalled();
});

it('SIGINT before the scenarios start still restores the device and does not run them', async () => {
  const controller = new AbortController();
  const ran = vi.fn();
  const s = setup({ deps: { signal: controller.signal }, scenarios: [scenario('a', async () => (ran(), []))] });
  const realExec = s.device.ssh.exec.bind(s.device.ssh);
  s.deps.ssh = { ...s.device.ssh, exec: async (cmd, o) => (cmd.startsWith('mkdir -p') && controller.abort(), realExec(cmd, o)) };
  expect(await s.run()).toBe(3);
  expect(ran).not.toHaveBeenCalled();
  deviceRestored(s);
});

it('a failed install still restores the device and exits 3', async () => {
  const s = setup({ scenarios: [scenario('a', async () => { throw new Error('must not run'); })] });
  const realCopy = s.device.ssh.copy.bind(s.device.ssh);
  s.deps.ssh = { ...s.device.ssh, copy: async (l, r) => { await realCopy(l, r); if (r.endsWith('.AppImage')) s.device.files.set(r, 'corrupted'); } };
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('does not match');
  deviceRestored(s);
});

it('a candidate AppImage that changed during the run fails the run', async () => {
  const s = setup({
    scenarios: [
      scenario('a', async () => {
        const installed = s.device.links.get(DEVICE.appLink)!;
        s.device.files.set(installed, 'swapped under us');
        return [pass('a.ok')];
      }),
    ],
  });
  // Like a runner error: nothing that was run can be trusted, so exit 3, and an override cannot excuse it.
  expect(await s.run()).toBe(3);
  expect(s.reports[0]!.results.map((r) => [r.id, r.status])).toEqual([['a.ok', 'pass'], ['suite.candidate-unchanged', 'fail']]);
});

it('an override does not excuse a candidate that changed under the run', async () => {
  const s = setup({
    opts: { override: 'known quirk' },
    scenarios: [scenario('a', async () => (s.device.files.set(s.device.links.get(DEVICE.appLink)!, 'swapped under us'), [pass('a.ok')]))],
  });
  expect(await s.run()).toBe(3);
  expect(s.reports[0]!.exitCode).toBe(3);
});

it('exits 3 when the device could not be fully restored, even if every check passed', async () => {
  const s = setup({ scenarios: [scenario('a', async () => [pass('a.ok')])] });
  const realExec = s.device.ssh.exec.bind(s.device.ssh);
  s.deps.ssh = { ...s.device.ssh, exec: async (cmd, o) => (cmd.startsWith('ln -sfn') && cmd.includes(original) ? { code: 1, stdout: '', stderr: 'denied' } : realExec(cmd, o)) };
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('restore-app-link');
  expect(s.device.files.has(DEVICE.lockFile)).toBe(true);
});

it('exits 3 when the helper cannot be started', async () => {
  const s = setup({ deps: { startHelper: async () => { throw new Error('device helper files not found at /x'); } } });
  expect(await s.run()).toBe(3);
  expect(s.log.join('\n')).toContain('device helper files not found');
});

it('keeps the watchdog fed while a scenario is quiet', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let inScenario!: () => void;
  const reached = new Promise<void>((r) => (inScenario = r));
  const s = setup({ scenarios: [scenario('quiet', async () => (inScenario(), await gate, []))] });
  const running = s.run();
  await reached;
  const arms = () => s.helper.calls.filter((c) => c.op === 'watchdog.arm').length;
  // The first arm, and the second that adds the installed suite build to the plan.
  expect(arms()).toBe(2);
  await vi.advanceTimersByTimeAsync(WATCHDOG_KEEPALIVE_MS * 2 + 1);
  expect(arms()).toBe(4);
  release();
  expect(await running).toBe(0);
  const after = arms();
  await vi.advanceTimersByTimeAsync(WATCHDOG_KEEPALIVE_MS * 3);
  expect(arms()).toBe(after);
});

it('puts scenario artifacts in a per-run folder under the output root', async () => {
  let dir = '';
  const s = setup({ scenarios: [scenario('a', async (ctx) => ((dir = ctx.artifactsDir), []))] });
  await s.run();
  expect(dir).toBe(join(s.outputRoot, '2026-10-28T12-00-00Z'));
});

it('parses the command line', () => {
  const exists = () => true;
  expect(parseCliArgs(['--device', 'steammachine-ts', '--appimage', '/x/L.AppImage'], { exists })).toEqual({
    device: 'steammachine-ts',
    appimage: '/x/L.AppImage',
    override: undefined,
    force: false,
    only: undefined,
    noUpload: false,
  });
  expect(parseCliArgs(['--device', 'd', '--appimage', 'a', '--override', 'why', '--force', '--only', 'x,y', '--no-upload'], { exists })).toMatchObject({
    override: 'why',
    force: true,
    only: ['x', 'y'],
    noUpload: true,
  });
  expect(() => parseCliArgs(['--device', 'd'])).toThrow('--appimage');
  expect(() => parseCliArgs(['--appimage', 'a'])).toThrow('--device');
  expect(() => parseCliArgs(['--device', 'd', '--appimage', 'a', '--bogus'])).toThrow();
});

// ---- --appimage ----
const scratchDir = () => mkdtempSync(join(tmpdir(), 'device-suite-cli-'));

it('a relative --appimage is resolved against the directory pnpm was started in (INIT_CWD), not the package directory it runs the script from', () => {
  const start = scratchDir();
  mkdirSync(join(start, 'apps', 'loadkit-desktop', 'release'), { recursive: true });
  const file = join(start, 'apps', 'loadkit-desktop', 'release', 'Loadkit-0.1.58.AppImage');
  writeFileSync(file, 'x');
  const elsewhere = scratchDir(); // the process's own cwd, as pnpm --filter leaves it: the package directory
  const opts = parseCliArgs(['--device', 'd', '--appimage', 'apps/loadkit-desktop/release/Loadkit-0.1.58.AppImage'], { env: { INIT_CWD: start }, cwd: elsewhere });
  expect(opts.appimage).toBe(file);
});

it('without INIT_CWD a relative --appimage is against the process\'s cwd; an absolute one is itself', () => {
  const dir = scratchDir();
  writeFileSync(join(dir, 'L.AppImage'), 'x');
  expect(parseCliArgs(['--device', 'd', '--appimage', 'L.AppImage'], { env: {}, cwd: dir }).appimage).toBe(join(dir, 'L.AppImage'));
  expect(parseCliArgs(['--device', 'd', '--appimage', join(dir, 'L.AppImage')], { cwd: '/elsewhere', env: { INIT_CWD: '/also-elsewhere' } }).appimage).toBe(join(dir, 'L.AppImage'));
});

it('an --appimage that is not a file is refused while parsing, naming the path it looked at and how to fix it, before anything touches the device', () => {
  const dir = scratchDir();
  let error: unknown;
  try {
    parseCliArgs(['--device', 'd', '--appimage', 'release/missing.AppImage'], { env: { INIT_CWD: dir } });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(AppImageNotFound);
  expect((error as Error).message).toContain(join(dir, 'release/missing.AppImage'));
  expect((error as Error).message).toMatch(/pnpm|absolute|relative/i);
  // A directory is not an AppImage either.
  expect(() => parseCliArgs(['--device', 'd', '--appimage', dir], { env: { INIT_CWD: '/' } })).toThrow(AppImageNotFound);
});

it('main exits 2 for a missing AppImage and never starts the helper', async () => {
  const errors: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(String(line)));
  try {
    expect(await main(['--device', 'd', '--appimage', join(scratchDir(), 'nope.AppImage')])).toBe(2);
  } finally {
    spy.mockRestore();
  }
  expect(errors.join('\n')).toContain('nope.AppImage');
});
