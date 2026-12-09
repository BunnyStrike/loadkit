import { describe, it, expect } from 'vitest';
import { runDoctor, parseTailscaleStatus, defaultInterface, parseWakeOn, type DoctorDeps } from './doctor';

const ROUTE = 'Iface\tDestination\tGateway\nenp1s0\t0000A8C0\t00000000\nenp1s0\t00000000\t0101A8C0\n';
const TS = JSON.stringify({ BackendState: 'Running', Self: { HostName: 'steambox', DNSName: 'steambox.tail1234.ts.net.', TailscaleIPs: ['100.64.0.7', 'fd7a::7'] } });

function deps(over: Partial<DoctorDeps> & { out?: Record<string, string | null> } = {}): DoctorDeps {
  const out: Record<string, string | null> = {
    'systemctl is-active sshd': 'active\n',
    'tailscale status --json': TS,
    'tailscale debug prefs': JSON.stringify({ RunSSH: true }),
    'systemctl is-enabled sleep.target': 'enabled\n',
    'ethtool enp1s0': 'Settings for enp1s0:\n\tSupports Wake-on: pumbg\n\tWake-on: g\n',
    ...over.out,
  };
  return {
    run: async (f, a) => { const v = out[[f, ...a].join(' ')]; if (v == null) throw new Error('fail'); return v; },
    readFile: (p) => {
      if (p === '/proc/net/route') return ROUTE;
      if (p === '/sys/class/net/enp1s0/address') return 'aa:bb:cc:dd:ee:ff\n';
      throw new Error('ENOENT');
    },
    lanSshProblem: () => null, controllers: () => 1, keepAwake: () => false, user: 'deck', now: () => 42,
    ...over,
  };
}
const byId = (r: Awaited<ReturnType<typeof runDoctor>>) => Object.fromEntries(r.checks.map(c => [c.id, c]));

describe('device doctor', () => {
  it('a healthy machine', async () => {
    const r = await runDoctor(deps());
    const c = byId(r);
    expect(r.at).toBe(42);
    expect(c['sshd']!.state).toBe('ok');
    expect(c['tailscale']).toMatchObject({ state: 'ok', detail: 'Connected as steambox.tail1234.ts.net.' });
    expect(r.tailscale.sshCommand).toBe('ssh deck@steambox.tail1234.ts.net');
    expect(c['sleep']!.state).toBe('warn');
    expect(c['controllers']!.detail).toBe('1 controller connected.');
    expect(r.wakeOnLan).toEqual({ interface: 'enp1s0', mac: 'aa:bb:cc:dd:ee:ff', wol: 'g' });
    expect(c['wol']!.state).toBe('ok');
  });

  it('the Steam Machine after the update: no sshd, no Tailscale, LAN SSH unavailable', async () => {
    const r = await runDoctor(deps({
      out: { 'systemctl is-active sshd': null, 'tailscale status --json': null, 'tailscale version': null },
      lanSshProblem: () => 'OpenSSH server (sshd) isn\'t installed.',
    }));
    const c = byId(r);
    expect(c['lan-ssh']!.state).toBe('warn');
    expect(c['sshd']).toMatchObject({ state: 'warn', fix: 'sudo systemctl enable --now sshd' });
    expect(c['tailscale']!.state).toBe('fail');
    expect(r.tailscale).toEqual({ installed: false, running: false });
  });

  it('suggests the fix for Tailscale SSH off, WoL off, and sleep held by keep-awake', async () => {
    const r = await runDoctor(deps({
      out: { 'tailscale debug prefs': JSON.stringify({ RunSSH: false }), 'ethtool enp1s0': 'Wake-on: d\n' },
      keepAwake: () => true, controllers: () => null,
    }));
    const c = byId(r);
    expect(c['tailscale']!.fix).toBe('sudo tailscale set --ssh');
    expect(c['wol']!.fix).toBe('sudo ethtool -s enp1s0 wol g');
    expect(c['sleep']!.state).toBe('ok');
    expect(c['controllers']!.state).toBe('unknown');
  });

  it('never passes an odd interface name to ethtool', async () => {
    const calls: string[] = [];
    const d = deps({ readFile: (p) => { if (p === '/proc/net/route') return 'Iface Destination\nen;rm -rf 00000000\n'; throw new Error(); } });
    const run = d.run;
    d.run = async (f, a) => { calls.push([f, ...a].join(' ')); return run(f, a); };
    const r = await runDoctor(d);
    expect(calls.some(c => c.startsWith('ethtool'))).toBe(false);
    expect(byId(r)['wol']!.state).toBe('unknown');
  });
});

describe('doctor parsers', () => {
  it('parses Tailscale status loosely', () => {
    expect(parseTailscaleStatus('nope', 'deck')).toEqual({ installed: true, running: false });
    expect(parseTailscaleStatus(JSON.stringify({ BackendState: 'Stopped' }), 'deck')).toEqual({ installed: true, running: false });
    const odd = parseTailscaleStatus(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'x; rm -rf ~.', TailscaleIPs: ['100.64.0.9'] } }), 'deck');
    expect(odd.sshCommand).toBe('ssh deck@100.64.0.9');
  });
  it('finds the default route and the Wake-on line', () => {
    expect(defaultInterface(ROUTE)).toBe('enp1s0');
    expect(defaultInterface('')).toBeUndefined();
    expect(parseWakeOn('\tSupports Wake-on: pumbg\n\tWake-on: d\n')).toBe('d');
    expect(parseWakeOn('nothing')).toBeUndefined();
  });
});
