// Fakes for the runner's tests: a helper that answers ops from a table, and a device that
// understands the few shell commands the runner sends. Nothing here touches a real device.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { HelperClient, HelperEvent } from './helper-client';
import type { Ssh } from './ssh';

export type OpHandler = (args: Record<string, unknown>) => unknown;
export type FakeHelper = HelperClient & { calls: { op: string; args: Record<string, unknown> }[]; closed: boolean };

const idle: Record<string, OpHandler> = {
  'focus.watch': () => ({ watching: true }),
  'focus.unwatch': () => ({ watching: false }),
  'nolaunch.set': () => ({}),
  'nolaunch.clear': () => ({}),
  'models.info': () => ({ steamModels: ['xbox360', 'xboxone', 'ds4', 'switchpro', '8bitdo'] }),
  'pad.unplugAll': () => ({}),
  'proc.find': () => ({ pids: [] }),
  'steam.url': () => ({}),
  'realpads.lastButtonAt': () => ({ at: null }),
  'realpads.list': () => [],
  'watchdog.arm': () => ({}),
  'watchdog.disarm': () => ({}),
};

/** Answers each op from `handlers` (over an idle device's defaults); an op nobody handles rejects. */
export function fakeHelper(handlers: Record<string, OpHandler> = {}): FakeHelper {
  const table = { ...idle, ...handlers };
  const helper: FakeHelper = {
    calls: [],
    closed: false,
    async request<T>(op: string, args: object = {}): Promise<T> {
      const a = args as Record<string, unknown>;
      helper.calls.push({ op, args: a });
      const handler = table[op];
      if (!handler) throw new Error(`fake helper has no handler for ${op}`);
      return (await handler(a)) as T;
    },
    events: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ value: undefined as unknown as HelperEvent, done: true }) }) }),
    channelLog: () => [],
    async close() {
      helper.closed = true;
    },
  };
  return helper;
}

export type FakeDevice = {
  ssh: Ssh;
  /** Remote files by path. */
  files: Map<string, string>;
  /** Remote symlinks: link path -> target. */
  links: Map<string, string>;
  /** Every command that reached `exec`, in order. */
  commands: string[];
  copies: { local: string; remote: string }[];
  /** The device's CLOCK_MONOTONIC in ms, as `python3 -c ...monotonic...` reports it. */
  monotonicMs: number;
  /** Pretend the copy of this local file arrives with different bytes. */
  corruptCopyOf: Set<string>;
  /** The kernel's boot id on this device (`/proc/sys/kernel/random/boot_id`). */
  bootId: string;
};

export const FAKE_BOOT_ID = '6c1f8a3e-0b1d-4c64-8a3f-1d2e3f4a5b6c';

const unquote = (s: string) => s.replace(/^'|'$/g, '').replace(/'\\''/g, "'");
const quoted = /'((?:[^']|'\\'')*)'/g;
const argsOf = (cmd: string) => [...cmd.matchAll(quoted)].map((m) => unquote(m[0]));

/** A device that understands the commands the runner sends: it keeps files, links and a lock. */
export function fakeDevice(initial: { files?: Record<string, string>; links?: Record<string, string> } = {}): FakeDevice {
  const dev: FakeDevice = {
    files: new Map(Object.entries(initial.files ?? {})),
    links: new Map(Object.entries(initial.links ?? {})),
    commands: [],
    copies: [],
    monotonicMs: 1_000_000,
    corruptCopyOf: new Set(),
    bootId: FAKE_BOOT_ID,
    ssh: undefined as unknown as Ssh,
  };
  const exists = (p: string) => dev.files.has(p) || dev.links.has(p);
  const one = (cmd: string): { code: number; stdout: string; stderr: string } => {
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    const no = (stderr = '') => ({ code: 1, stdout: '', stderr });
    const [a, b] = argsOf(cmd);
    if (cmd.startsWith('readlink ')) return dev.links.has(a!) ? ok(`${dev.links.get(a!)}\n`) : no();
    if (/^test -[efd] /.test(cmd)) return exists(a!) ? ok() : no();
    if (cmd.startsWith('mkdir -p ') || cmd.startsWith('chmod ')) return ok();
    if (cmd.startsWith(': > ')) return dev.files.set(a!, ''), ok();
    if (cmd.startsWith('touch ')) return dev.files.set(a!, dev.files.get(a!) ?? ''), ok();
    // `cat /proc/sys/kernel/random/boot_id > '<file>'`: the flag files the runner writes.
    if (/^cat '?\/proc\/sys\/kernel\/random\/boot_id'? > /.test(cmd)) return dev.files.set(b!, `${dev.bootId}\n`), ok();
    if (cmd.startsWith('cat ')) return dev.files.has(a!) ? ok(dev.files.get(a!)) : no(`cat: ${a}: No such file`);
    if (cmd.startsWith('rm -f ')) return dev.files.delete(a!), dev.links.delete(a!), ok();
    if (cmd.startsWith('ln -sfn ')) return dev.links.set(b!, a!), ok();
    if (cmd.startsWith('cp -p ')) return dev.files.has(a!) ? (dev.files.set(b!, dev.files.get(a!)!), ok()) : no('No such file');
    if (cmd.startsWith('mv -f ')) {
      if (!dev.files.has(a!)) return no('No such file');
      return dev.files.set(b!, dev.files.get(a!)!), dev.files.delete(a!), ok();
    }
    if (cmd.startsWith('sha256sum ')) {
      return dev.files.has(a!) ? ok(`${createHash('sha256').update(dev.files.get(a!)!).digest('hex')}  ${a}\n`) : no('No such file');
    }
    if (cmd.includes('noclobber')) return exists(a!) ? no('cannot overwrite existing file') : (dev.files.set(a!, 'run'), ok());
    if (cmd.startsWith('python3 -c') && cmd.includes('monotonic')) return ok(`${dev.monotonicMs}\n`);
    return no(`fake device does not know: ${cmd}`);
  };
  dev.ssh = {
    async exec(cmd) {
      dev.commands.push(cmd);
      // `a && b` runs b only when a succeeds; the output is the last command's.
      let result = { code: 0, stdout: '', stderr: '' };
      for (const part of cmd.split(' && ')) {
        result = one(part);
        if (result.code !== 0) break;
      }
      return result;
    },
    async copy(local, remote) {
      dev.copies.push({ local, remote });
      const target = remote.endsWith('/') ? remote + basename(local) : remote;
      const bytes = readFileSync(local, 'utf8');
      dev.files.set(target, dev.corruptCopyOf.has(local) ? `${bytes}!` : bytes);
    },
    spawn(): ChildProcessWithoutNullStreams {
      throw new Error('fake device: spawn is not used');
    },
  };
  return dev;
}
