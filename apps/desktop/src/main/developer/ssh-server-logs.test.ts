import { describe, it, expect } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import { createSshServer, type SshServerDeps } from './ssh-server';

const KEYS = '/ud/developer/ssh/authorized_keys';
const v4 = (address: string): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: null });

function harness(over: { stopFails?: () => boolean; runFails?: () => boolean } = {}) {
  const files = new Map<string, string>([[KEYS, 'ssh-ed25519 AAAA me@laptop\n']]);
  const modes = new Map<string, number | undefined>();
  const events: string[] = [];
  const chmods = new Map<string, number>();
  let t = 1_000_000;
  const fs: SshServerDeps['fs'] = {
    existsSync: p => files.has(p) || p === '/usr/sbin/sshd' || p === '/usr/bin/systemd-run',
    readFileSync: ((p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)!; }) as never,
    writeFileSync: ((p: string, d: string, o?: { mode?: number }) => { files.set(p, String(d)); modes.set(p, o?.mode); }) as never,
    mkdirSync: (() => undefined) as never,
    chmodSync: (p, m) => { chmods.set(p, m); },
  };
  const server = createSshServer({
    execFile: async (file, args) => {
      if (file === 'ssh-keygen') { const f = args[args.indexOf('-f') + 1]!; files.set(f, 'K'); }
      if (file === 'systemd-run' && over.runFails?.()) throw Object.assign(new Error('nope'), { code: 1 });
      if (file === 'systemctl' && args[1] === 'is-active') return { stdout: 'active\n', stderr: '' };
      if (file === 'systemctl' && args[1] === 'stop' && over.stopFails?.()) throw Object.assign(new Error('busy'), { code: 1, stderr: 'busy' });
      return { stdout: '', stderr: '' };
    },
    fs, now: () => t, userDataDir: '/ud', user: 'deck', uid: 1000, home: '/home/deck',
    networkInterfaces: () => ({ wlan0: [v4('192.168.1.20')] }), pause: async () => undefined,
    logs: { enable: () => events.push('enable'), disable: () => events.push('disable') },
  });
  return { server, files, modes, chmods, events, advance: (ms: number) => { t += ms; } };
}

describe('developer log sink and loadkit-logs script', () => {
  it('start installs loadkit-logs (0755, absolute log path) in the bin dir and enables the sink', async () => {
    const h = harness();
    expect(h.events).toEqual([]);
    expect(await h.server.start(60)).toEqual({ ok: true });
    const script = '/ud/developer/bin/loadkit-logs';
    expect(h.files.get(script)).toBe('#!/bin/sh\nexec tail -n 200 -F "/ud/logs/loadkit.log"\n');
    expect(h.modes.get(script)).toBe(0o755);
    expect(h.chmods.get(script)).toBe(0o755);
    expect(h.server.logScriptPath).toBe(script);
    expect(h.files.get('/ud/developer/ssh/sshd_config')).toContain('/ud/developer/bin');
    expect(h.events).toEqual(['enable']);
  });

  it('a refused start never enables the sink', async () => {
    const h = harness();
    h.files.delete(KEYS);
    expect((await h.server.start(60)).ok).toBe(false);
    expect(h.events).not.toContain('enable');
  });

  it('off disables it', async () => {
    const h = harness();
    await h.server.start(60);
    await h.server.stop('off');
    expect(h.events).toEqual(['enable', 'disable']);
  });

  it('timeout disables it', async () => {
    const h = harness();
    await h.server.start(60);
    h.advance(61 * 60_000);
    await h.server.stop('timeout');
    expect(h.events).toEqual(['enable', 'disable']);
  });

  it('quit disables it even if the unit cannot be stopped', async () => {
    let failing = false;
    const h = harness({ stopFails: () => failing });
    await h.server.start(60);
    failing = true;
    await h.server.stop('quit');
    expect(h.events).toEqual(['enable', 'disable']);
  });

  it('a stuck stop (relaunch failed and the unit could not be stopped) disables it', async () => {
    let breakIt = false;
    let stops = 0;
    const h = harness({ stopFails: () => breakIt && stops++ > 0, runFails: () => breakIt });
    await h.server.start(60);
    breakIt = true; // extend: first stop succeeds, the relaunch fails, the cleanup stop fails
    await h.server.extend(30);
    expect(h.server.state().error).toMatch(/Retrying/);
    expect(h.events).toEqual(['enable', 'disable']);
  });

  it('adopt/cleanup on start leaves it disabled', async () => {
    const h = harness();
    await h.server.adoptOrCleanup({ unlocked: false, devtools: false, history: [] } as never);
    expect(h.events).not.toContain('enable');
  });
});
