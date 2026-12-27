import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import { toolsOff, type DeveloperFile } from './store';
import type { DeveloperHistoryEntry } from '../../shared/types';
import { createSshServer, type SshServerDeps } from './ssh-server';

const HOUR = 3_600_000;
const SSH_DIR = '/ud/developer/ssh';
const v4 = (address: string): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: null });

type Call = [string, string[]];
const GUARD_STOP: Call = ['systemctl', ['--user', 'stop', 'loadkit-dev-ssh-guard.timer', 'loadkit-dev-ssh-guard.service']];
const GUARD_RUN: Call = ['systemd-run', ['--user', '--collect', '--quiet', '--unit=loadkit-dev-ssh-guard', '--on-active=120', 'systemctl', '--user', 'stop', 'loadkit-dev-ssh']];

function harness(over: { files?: Record<string, string>; ifaces?: ReturnType<SshServerDeps['networkInterfaces']>; exec?: (file: string, args: string[]) => { stdout?: string; error?: object } | undefined; exists?: (p: string) => boolean } = {}) {
  const files = new Map<string, string>(Object.entries(over.files ?? { [`${SSH_DIR}/authorized_keys`]: 'ssh-ed25519 AAAA me@laptop\n' }));
  const modes = new Map<string, number | undefined>();
  const calls: Call[] = [];
  let t = 1_000_000;
  const history: DeveloperHistoryEntry[] = [];
  const resumeCbs: Array<() => void> = [];
  const sink: string[] = [];
  let offs = 0;
  const exec: SshServerDeps['execFile'] = async (file, args) => {
    calls.push([file, args]);
    const custom = over.exec?.(file, args);
    if (custom?.error) throw Object.assign(new Error('failed'), custom.error);
    if (custom) return { stdout: custom.stdout ?? '', stderr: '' };
    if (file === 'ssh-keygen') {
      const f = args[args.indexOf('-f') + 1]!;
      files.set(f, 'HOSTKEY'); files.set(`${f}.pub`, 'PUB');
    }
    if (file === 'systemctl' && args[1] === 'is-active') return { stdout: 'active\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  const fs: SshServerDeps['fs'] = {
    existsSync: p => (over.exists ? over.exists(p) : files.has(p) || p === '/usr/sbin/sshd' || p === '/usr/bin/systemd-run'),
    readFileSync: ((p: string) => { if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(p)!; }) as never,
    writeFileSync: ((p: string, d: string, o?: { mode?: number }) => { files.set(p, String(d)); modes.set(p, o?.mode); }) as never,
    mkdirSync: (() => undefined) as never,
    chmodSync: (() => undefined) as never,
  };
  const server = createSshServer({
    execFile: exec, fs, now: () => t, userDataDir: '/ud', user: 'deck', uid: 1000, home: '/home/deck',
    networkInterfaces: () => over.ifaces ?? ({ wlan0: [v4('192.168.1.20')] }),
    record: e => history.push(e), logs: { enable: () => sink.push('enable'), disable: () => sink.push('disable') }, onOff: () => { offs++; },
    pause: async () => undefined, powerMonitor: { on: (_e: 'resume', cb: () => void) => { resumeCbs.push(cb); } },
  });
  const spawned = () => calls.filter(([f]) => f === 'systemd-run');
  return { server, sink, offs: () => offs, resume: () => resumeCbs.forEach(c => c()), calls, files, modes, history, spawned, advance: (ms: number) => { t += ms; }, setNow: (n: number) => { t = n; } };
}

describe('start refusals spawn nothing', () => {
  it('no private address -> "Not on a home network"', async () => {
    const h = harness({ ifaces: { tun0: [v4('100.64.1.9')], lo: [{ ...v4('127.0.0.1'), internal: true }] } });
    const r = await h.server.start(60);
    expect(r).toEqual({ ok: false, error: 'Not on a home network' });
    expect(h.calls).toEqual([]);
    expect(h.server.state()).toMatchObject({ on: false, error: 'Not on a home network' });
  });
  it('no sshd', async () => {
    const h = harness({ exists: p => p !== '/usr/sbin/sshd' && p !== '/usr/bin/sshd' });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.server.unavailableReason()).toMatch(/sshd/);
  });
  it('no systemd-run', async () => {
    const h = harness({ exists: p => p === '/usr/sbin/sshd' || p === `${SSH_DIR}/authorized_keys` });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.server.unavailableReason()).toMatch(/systemd-run/);
  });
  it.each([
    ['missing file', {}],
    ['empty file', { [`${SSH_DIR}/authorized_keys`]: '' }],
    ['blank lines only', { [`${SSH_DIR}/authorized_keys`]: '\n  \n' }],
    ['comments only', { [`${SSH_DIR}/authorized_keys`]: '# nothing\n' }],
  ])('no key (%s) -> "Add a key first"', async (_n, files) => {
    const h = harness({ files });
    expect(await h.server.start(60)).toEqual({ ok: false, error: 'Add a key first' });
    expect(h.calls).toEqual([]);
  });
  it('rejects a bad duration without spawning', async () => {
    const h = harness();
    for (const m of [0, -1, 61, 1.5, NaN]) expect((await h.server.start(m)).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });
});

describe('start', () => {
  it('writes a 0600 config, generates the host key once, runs the unit, records endsAt and history', async () => {
    const h = harness();
    const changed = vi.fn();
    h.server.onChanged(changed);
    expect(await h.server.start(60)).toEqual({ ok: true });
    expect(h.server.state()).toMatchObject({ on: true, endsAt: 1_000_000 + HOUR, user: 'deck', port: 2222, address: '192.168.1.20', command: 'ssh -p 2222 deck@192.168.1.20' });
    expect(h.history).toEqual([{ at: 1_000_000, event: 'on' }]);
    const cfg = h.files.get(`${SSH_DIR}/sshd_config`)!;
    expect(cfg).toContain('AllowUsers deck@10.0.0.0/8');
    expect(cfg).toContain(`HostKey ${SSH_DIR}/ssh_host_ed25519_key`);
    expect(h.modes.get(`${SSH_DIR}/sshd_config`)).toBe(0o600);
    const keygen = h.calls.filter(([f]) => f === 'ssh-keygen');
    expect(keygen).toEqual([['ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'loadkit-developer', '-f', `${SSH_DIR}/ssh_host_ed25519_key`]]]);
    expect(h.spawned()).toEqual([['systemd-run', [
      '--user', '--collect', '--quiet', '--unit=loadkit-dev-ssh', '--property=RuntimeMaxSec=3600',
      '--setenv=PATH=/usr/local/bin:/usr/bin:/bin', '--setenv=HOME=/home/deck', '--setenv=USER=deck',
      '/usr/sbin/sshd', '-D', '-e', '-f', `${SSH_DIR}/sshd_config`]]]);
    expect(changed).toHaveBeenCalled();
  });
  it('clears any leftover unit before launching and checks it came up', async () => {
    const h = harness();
    await h.server.start(60);
    const order = h.calls.map(([f, a]) => `${f} ${a[1] === 'stop' || a[1] === 'is-active' ? a[1] : ''}`.trim());
    expect(order.indexOf('systemctl stop')).toBeLessThan(order.indexOf('systemd-run'));
    expect(order.indexOf('systemd-run')).toBeLessThan(order.indexOf('systemctl is-active'));
  });
  it('does not regenerate an existing host key', async () => {
    const h = harness({ files: { [`${SSH_DIR}/authorized_keys`]: 'k\n', [`${SSH_DIR}/ssh_host_ed25519_key`]: 'HOSTKEY' } });
    await h.server.start(60);
    expect(h.calls.some(([f]) => f === 'ssh-keygen')).toBe(false);
  });
  it('is idempotent while on: no second spawn', async () => {
    const h = harness();
    await h.server.start(60);
    expect(await h.server.start(60)).toEqual({ ok: true });
    expect(h.spawned()).toHaveLength(1);
  });
  it('concurrent starts launch once', async () => {
    const h = harness();
    await Promise.all([h.server.start(60), h.server.start(60)]);
    expect(h.spawned()).toHaveLength(1);
  });
  it('a failed launch reports off with a reason and records nothing', async () => {
    const h = harness({ exec: f => (f === 'systemd-run' ? { error: { code: 1 } } : undefined) });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.server.state().on).toBe(false);
    expect(h.server.state().error).toBeTruthy();
    expect(h.history).toEqual([]);
  });
  it('a unit that is not active afterwards is torn down and reported as failed', async () => {
    const h = harness({ exec: (f, a) => (f === 'systemctl' && a[1] === 'is-active' ? { error: { code: 3, stdout: 'failed\n' } } : undefined) });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.server.state().on).toBe(false);
    expect(h.calls.filter(([f, a]) => f === 'systemctl' && a[1] === 'stop').length).toBeGreaterThanOrEqual(2);
  });
  it('a failing host key generation spawns nothing', async () => {
    const h = harness({ exec: f => (f === 'ssh-keygen' ? { error: { code: 'ENOENT' } } : undefined) });
    expect((await h.server.start(60)).ok).toBe(false);
    expect(h.spawned()).toEqual([]);
  });
  it('reports a blocked firewall with the command, read-only', async () => {
    const h = harness({ exec: (f, a) => (f === 'firewall-cmd' ? (a[0] === '--state' ? { stdout: 'running\n' } : { error: { code: 1, stdout: 'no\n' } }) : undefined) });
    await h.server.start(60);
    expect(h.server.state()).toMatchObject({ on: true, firewallBlocked: true, firewallCommand: 'sudo firewall-cmd --add-port=2222/tcp' });
  });
});

describe('timeout and stop', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('the timer fires stop(timeout) at endsAt', async () => {
    const h = harness();
    await h.server.start(60);
    h.calls.length = 0;
    h.advance(HOUR);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(h.calls).toEqual([['systemctl', ['--user', 'stop', 'loadkit-dev-ssh']], GUARD_STOP]);
    expect(h.server.state()).toMatchObject({ on: false });
    expect(h.server.state().endsAt).toBeUndefined();
    expect(h.history.map(e => e.event)).toEqual(['on', 'timeout']);
  });
  it('stop(off) stops the unit and records off once', async () => {
    const h = harness();
    await h.server.start(60);
    await h.server.stop('off');
    await h.server.stop('off');
    expect(h.server.state().on).toBe(false);
    expect(h.history.map(e => e.event)).toEqual(['on', 'off']);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(h.history.map(e => e.event)).toEqual(['on', 'off']);
  });
  it('stop(quit) stops the unit and writes no history', async () => {
    const h = harness();
    await h.server.start(60);
    h.calls.length = 0;
    await h.server.stop('quit');
    expect(h.calls).toEqual([['systemctl', ['--user', 'stop', 'loadkit-dev-ssh']], GUARD_STOP]);
    expect(h.history.map(e => e.event)).toEqual(['on']);
  });
  it('treats "unit not loaded" as success', async () => {
    const h = harness();
    await h.server.start(60);
    const e = { code: 5, stderr: 'Failed to stop loadkit-dev-ssh.service: Unit loadkit-dev-ssh.service not loaded.' };
    const h2 = harness({ exec: (f, a) => (f === 'systemctl' && a[1] === 'stop' ? { error: e } : undefined) });
    await h2.server.start(60);
    await h2.server.stop('off');
    expect(h2.server.state().on).toBe(false);
  });
  it('a stop that really fails keeps reporting on, with an error', async () => {
    let failing = false;
    const h = harness({ exec: (f, a) => (failing && f === 'systemctl' && a[1] === 'stop' ? { error: { code: 1, stderr: 'Failed to connect to bus' } } : undefined) });
    await h.server.start(60);
    failing = true;
    await h.server.stop('off');
    expect(h.server.state()).toMatchObject({ on: true });
    expect(h.server.state().error).toBeTruthy();
    expect(h.history.map(e => e.event)).toEqual(['on']);
  });
  it('a failed timeout stop is retried', async () => {
    let failing = false;
    const h = harness({ exec: (f, a) => (failing && f === 'systemctl' && a[1] === 'stop' ? { error: { code: 1, stderr: 'busy' } } : undefined) });
    await h.server.start(60);
    failing = true;
    h.advance(HOUR);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(h.server.state().on).toBe(true);
    failing = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.server.state().on).toBe(false);
    expect(h.history.map(e => e.event)).toEqual(['on', 'timeout']);
  });
});

describe('restart', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing while off', async () => {
    const h = harness();
    expect(await h.server.restart()).toEqual({ ok: true });
    expect(h.calls).toEqual([]);
  });
  it('relaunches the unit keeping the original end time and records nothing', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(20 * 60_000);
    h.calls.length = 0;
    const endsAt = h.server.state().endsAt;
    expect(await h.server.restart()).toEqual({ ok: true });
    expect(h.server.state().endsAt).toBe(endsAt);
    expect(h.server.state().on).toBe(true);
    expect(h.calls.some(([f, a]) => f === 'systemctl' && a.includes('stop'))).toBe(true);
    expect(h.spawned()).toHaveLength(1);
    expect(h.spawned()[0]![1]).toContain('--property=RuntimeMaxSec=2400');
    expect(h.history.map(e => e.event)).toEqual(['on']);
  });
});

describe('extend', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('refuses while off, spawning nothing', async () => {
    const h = harness();
    expect(await h.server.extend(60)).toEqual({ ok: false, error: 'Developer access is off' });
    expect(h.calls).toEqual([]);
  });
  it('restarts the unit with the full time left and moves the timer', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(20 * 60_000);
    h.calls.length = 0;
    expect(await h.server.extend(60)).toEqual({ ok: true });
    expect(h.server.state().endsAt).toBe(1_000_000 + HOUR + HOUR);
    const run = h.spawned();
    expect(run).toHaveLength(1);
    expect(run[0]![1]).toContain('--property=RuntimeMaxSec=6000');
    expect(h.history.map(e => e.event)).toEqual(['on', 'extended']);
    // old deadline passes: still on; new deadline: off
    h.advance(40 * 60_000);
    await vi.advanceTimersByTimeAsync(40 * 60_000);
    expect(h.server.state().on).toBe(true);
    h.advance(60 * 60_000);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.server.state().on).toBe(false);
  });
  it('a stale queued timeout does not stop an extended session', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(HOUR - 1000);
    const ext = h.server.extend(60);
    const stale = h.server.stop('timeout');
    await Promise.all([ext, stale]);
    expect(h.server.state().on).toBe(true);
  });
  it('never lets the remaining time exceed 4 hours', async () => {
    const h = harness();
    await h.server.start(60);
    for (let i = 0; i < 3; i++) expect(await h.server.extend(60)).toEqual({ ok: true });
    expect(h.server.state().endsAt).toBe(1_000_000 + 4 * HOUR);
    h.calls.length = 0;
    expect(await h.server.extend(60)).toEqual({ ok: false, error: 'Already at the 4-hour limit' });
    expect(h.calls).toEqual([]);
    expect(h.server.state().on).toBe(true);
  });
  it('clamps a partial extend to the cap', async () => {
    const h = harness();
    await h.server.start(60);
    await h.server.extend(60); await h.server.extend(60); await h.server.extend(60);
    h.advance(30 * 60_000); // 3.5h left
    expect(await h.server.extend(60)).toEqual({ ok: true });
    expect(h.server.state().endsAt).toBe(1_000_000 + 30 * 60_000 + 4 * HOUR);
    expect(h.spawned().at(-1)![1]).toContain('--property=RuntimeMaxSec=14400');
  });
  it('re-checks keys before touching the running unit', async () => {
    const h = harness();
    await h.server.start(60);
    h.files.set(`${SSH_DIR}/authorized_keys`, '');
    h.calls.length = 0;
    expect(await h.server.extend(60)).toEqual({ ok: false, error: 'Add a key first' });
    expect(h.calls).toEqual([]);
    expect(h.server.state().on).toBe(true);
  });
  it('if the restart fails, reports off', async () => {
    let failRun = false;
    const h = harness({ exec: f => (failRun && f === 'systemd-run' ? { error: { code: 1 } } : undefined) });
    await h.server.start(60);
    failRun = true;
    const r = await h.server.extend(60);
    expect(r.ok).toBe(false);
    expect(h.server.state().on).toBe(false);
  });
});

describe('teardown that fails never reports off', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const busFail = { error: { code: 1, stderr: 'Failed to connect to bus' } };

  it('launch failure whose cleanup stop also fails keeps on + error and retries until it works', async () => {
    let broken = true;
    const h = harness({ exec: (f, a) => {
      if (f === 'systemd-run') return { error: { code: 1 } };
      if (broken && f === 'systemctl' && a[1] === 'stop' && h.calls.filter(([x]) => x === 'systemd-run').length > 0) return busFail;
      return undefined;
    } });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.server.state().on).toBe(true);
    expect(h.server.state().error).toBeTruthy();
    broken = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.server.state().on).toBe(false);
  });
  it('unit not active and cleanup stop fails: also stays on', async () => {
    let calls = 0;
    const h = harness({ exec: (f, a) => {
      if (f === 'systemctl' && a[1] === 'is-active') return { error: { code: 3 } };
      if (f === 'systemctl' && a[1] === 'stop') { calls++; return calls > 1 ? busFail : undefined; }
      return undefined;
    } });
    expect((await h.server.start(60)).ok).toBe(false);
    expect(h.server.state().on).toBe(true);
  });
  it('adoptOrCleanup whose stop fails keeps on + error and retries, then reports off without history', async () => {
    let broken = true;
    const h = harness({ exec: (f, a) => (broken && f === 'systemctl' && a[1] === 'stop' ? busFail : undefined) });
    await h.server.adoptOrCleanup({ unlocked: false, devtools: false, history: [], tools: toolsOff() });
    expect(h.server.state().on).toBe(true);
    expect(h.server.state().error).toBeTruthy();
    broken = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.server.state().on).toBe(false);
    expect(h.history).toEqual([]);
  });
  it('an unloaded unit during cleanup is success', async () => {
    const h = harness({ exec: (f, a) => (f === 'systemctl' && a[1] === 'stop' ? { error: { code: 5, stderr: 'Unit loadkit-dev-ssh.service not loaded.' } } : undefined) });
    await h.server.adoptOrCleanup({ unlocked: false, devtools: false, history: [], tools: toolsOff() });
    expect(h.server.state().on).toBe(false);
  });
});

describe('suspend / resume', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('on resume past endsAt it stops with timeout', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(2 * HOUR); // clock jumped while suspended; the timer never fired
    h.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.server.state().on).toBe(false);
    expect(h.history.map(e => e.event)).toEqual(['on', 'timeout']);
  });
  it('on resume before endsAt it stays on', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(10 * 60_000);
    h.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.server.state().on).toBe(true);
  });
  it('resume while off does nothing', async () => {
    const h = harness();
    h.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toEqual([]);
  });
});

describe('adoptOrCleanup', () => {
  const file: DeveloperFile = { unlocked: true, devtools: false, history: [], tools: toolsOff() };
  it('with no keepUntil stops any leftover unit and reports off', async () => {
    const h = harness();
    await h.server.adoptOrCleanup(file);
    expect(h.calls).toEqual([['systemctl', ['--user', 'stop', 'loadkit-dev-ssh']], GUARD_STOP]);
    expect(h.server.state().on).toBe(false);
    expect(h.history).toEqual([]);
  });
  it('does not throw if the cleanup itself fails (and does not claim off; see the teardown tests)', async () => {
    vi.useFakeTimers();
    const h = harness({ exec: () => ({ error: { code: 1, stderr: 'Failed to connect to bus' } }) });
    await expect(h.server.adoptOrCleanup(file)).resolves.toBeUndefined();
    expect(h.server.state().on).toBe(true);
    vi.useRealTimers();
  });
  it('adopts an active unit with a future keepUntil: on, original endsAt, sink enabled, no stop or launch', async () => {
    const h = harness();
    const keep = 1_000_000 + 30 * 60_000;
    await h.server.adoptOrCleanup({ ...file, devtools: true, relaunchKeepUntil: keep });
    expect(h.server.state()).toMatchObject({ on: true, endsAt: keep, command: 'ssh -p 2222 deck@192.168.1.20' });
    expect(h.calls.some(([f, a]) => f === 'systemctl' && a[1] === 'stop' && a[2] === 'loadkit-dev-ssh')).toBe(false);
    expect(h.calls).toContainEqual(GUARD_STOP);
    expect(h.spawned()).toEqual([]);
    expect(h.sink).toEqual(['enable']);
    expect(h.history).toEqual([]);
  });
  it('an adopted unit times out at its original end (timer armed) and clears devtools via onOff', async () => {
    vi.useFakeTimers();
    const h = harness();
    await h.server.adoptOrCleanup({ ...file, devtools: true, relaunchKeepUntil: 1_000_000 + 60_000 });
    h.advance(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.server.state().on).toBe(false);
    expect(h.history.map(e => e.event)).toEqual(['timeout']);
    expect(h.offs()).toBeGreaterThan(0);
    expect(h.sink).toEqual(['enable', 'disable']);
    vi.useRealTimers();
  });
  it('an adopted unit honours resume past its end', async () => {
    const h = harness();
    await h.server.adoptOrCleanup({ ...file, devtools: true, relaunchKeepUntil: 1_000_000 + 60_000 });
    h.advance(2 * HOUR);
    h.resume();
    await new Promise(r => setTimeout(r, 0));
    expect(h.server.state().on).toBe(false);
  });
  it('a future keepUntil but an inactive unit is cleaned up, not adopted', async () => {
    const h = harness({ exec: (f, a) => (f === 'systemctl' && a[1] === 'is-active' ? { error: { code: 3 } } : undefined) });
    await h.server.adoptOrCleanup({ ...file, devtools: true, relaunchKeepUntil: 9_999_999_999 });
    expect(h.server.state().on).toBe(false);
    expect(h.calls.some(([f, a]) => f === 'systemctl' && a[1] === 'stop')).toBe(true);
    expect(h.offs()).toBeGreaterThan(0);
  });
  it('no keepUntil at all never even asks is-active', async () => {
    const h = harness();
    await h.server.adoptOrCleanup({ ...file, devtools: true });
    expect(h.calls.some(([, a]) => a[1] === 'is-active')).toBe(false);
  });
  it('keepUntil in the past stops the leftover and never adopts', async () => {
    const h = harness();
    await h.server.adoptOrCleanup({ ...file, devtools: true, relaunchKeepUntil: 1 });
    expect(h.calls).toEqual([['systemctl', ['--user', 'stop', 'loadkit-dev-ssh']], GUARD_STOP]);
    expect(h.server.state().on).toBe(false);
  });
});

describe('unavailableReason', () => {
  it('is null when sshd and systemd-run exist', () => {
    expect(harness().server.unavailableReason()).toBeNull();
  });
});

describe('relaunch guard', () => {
  it('armGuard runs the transient timer with an args array and reports success', async () => {
    const h = harness();
    expect(await h.server.armGuard()).toBe(true);
    expect(h.calls).toEqual([GUARD_RUN]);
  });
  it('armGuard reports failure when systemd-run fails', async () => {
    const h = harness({ exec: f => (f === 'systemd-run' ? { error: { code: 1 } } : undefined) });
    expect(await h.server.armGuard()).toBe(false);
  });
  it('disarmGuard stops the timer and service and tolerates not-loaded', async () => {
    const h = harness({ exec: (f, a) => (a[2] === 'loadkit-dev-ssh-guard.timer' ? { error: { code: 5, stderr: 'not loaded' } } : undefined) });
    await expect(h.server.disarmGuard()).resolves.toBeUndefined();
    expect(h.calls).toEqual([GUARD_STOP]);
  });
  it('a normal stop disarms the guard', async () => {
    const h = harness();
    await h.server.start(60);
    h.calls.length = 0;
    await h.server.stop('off');
    expect(h.calls).toContainEqual(GUARD_STOP);
  });
  it('a failed unit stop does not disarm the guard', async () => {
    vi.useFakeTimers();
    const h = harness({ exec: (f, a) => (f === 'systemctl' && a[2] === 'loadkit-dev-ssh' && a[1] === 'stop' ? { error: { code: 1, stderr: 'bus' } } : undefined) });
    await h.server.adoptOrCleanup({ unlocked: true, devtools: false, history: [], tools: toolsOff() });
    expect(h.calls).not.toContainEqual(GUARD_STOP);
    vi.useRealTimers();
  });
});

describe('stuck leftover unit at start', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('a failed stop of a leftover unit is stuck-on with an error, and a second start reports it', async () => {
    const h = harness({ exec: (f, a) => (f === 'systemctl' && a[1] === 'stop' && a[2] === 'loadkit-dev-ssh' ? { error: { code: 1, stderr: 'bus' } } : undefined) });
    const r = await h.server.start(60);
    expect(r.ok).toBe(false);
    expect(h.server.state()).toMatchObject({ on: true });
    expect(h.server.state().error).toBeTruthy();
    const again = await h.server.start(60);
    expect(again).toEqual({ ok: false, error: h.server.state().error });
    expect(h.spawned()).toEqual([]);
  });
});

describe('extend gain floor', () => {
  it('refuses when less than a minute could be added', async () => {
    const h = harness();
    await h.server.start(60);
    await h.server.extend(60); await h.server.extend(60); await h.server.extend(60);
    h.advance(30_000); // 4h - 30s left: a 30 s gain
    h.calls.length = 0;
    expect(await h.server.extend(60)).toEqual({ ok: false, error: 'Already at the 4-hour limit' });
    expect(h.calls).toEqual([]);
  });
});
