import type { DoctorCheck, DoctorReport } from '../../../shared/types';

/** What the doctor may read. Every call is read-only: nothing here changes the machine. */
export interface DoctorDeps {
  /** Runs a program and resolves its stdout; rejects on a missing program, a non-zero exit or a timeout. */
  run: (file: string, args: string[]) => Promise<string>;
  readFile: (path: string) => string;
  /** Why Loadkit's own LAN SSH can't run here, or null when it can. */
  lanSshProblem: () => string | null;
  /** How many controllers the gamepad reader holds open, or null when it isn't running. */
  controllers: () => number | null;
  /** True while the keep-awake tool is holding sleep off. */
  keepAwake: () => boolean;
  user: string;
  now: () => number;
}

type Tailscale = DoctorReport['tailscale'];
/** A tailnet name or address that is safe to put in a copyable ssh command. */
const SAFE_HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*$/;

/** Reads `tailscale status --json`. Only the fields the screen shows are kept. */
export function parseTailscaleStatus(json: string, user: string): Tailscale {
  try {
    const s = JSON.parse(json) as { BackendState?: unknown; Self?: { HostName?: unknown; DNSName?: unknown; TailscaleIPs?: unknown } };
    const running = s.BackendState === 'Running';
    const self = s.Self ?? {};
    const name = typeof self.HostName === 'string' ? self.HostName : undefined;
    const dnsName = typeof self.DNSName === 'string' && self.DNSName ? self.DNSName.replace(/\.$/, '') : undefined;
    const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((x): x is string => typeof x === 'string') : [];
    const ipv4 = ips.find(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
    const host = [dnsName, ipv4].find((h): h is string => !!h && SAFE_HOST_RE.test(h));
    return {
      installed: true, running,
      ...(name ? { name } : {}), ...(dnsName ? { dnsName } : {}), ...(ipv4 ? { ipv4 } : {}),
      ...(running && host ? { sshCommand: `ssh ${user}@${host}` } : {}),
    };
  } catch {
    return { installed: true, running: false };
  }
}

/** The interface the default route uses, from /proc/net/route. */
export function defaultInterface(route: string): string | undefined {
  for (const line of route.split('\n').slice(1)) {
    const [iface, dest] = line.trim().split(/\s+/);
    if (iface && dest === '00000000') return iface;
  }
  return undefined;
}

/** "Wake-on: g" from `ethtool <if>`; undefined when ethtool didn't say. */
export function parseWakeOn(ethtool: string): string | undefined {
  const m = /^\s*Wake-on:\s*(\S+)/m.exec(ethtool);
  return m?.[1];
}

const SAFE_IFACE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/;

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const quiet = async (file: string, args: string[]): Promise<string | null> => {
    try { return await deps.run(file, args); } catch { return null; }
  };

  // Loadkit's own LAN SSH (the pairing opt-in).
  const lan = deps.lanSshProblem();
  checks.push(lan
    ? { id: 'lan-ssh', label: 'LAN SSH (Loadkit)', state: 'warn', detail: lan }
    : { id: 'lan-ssh', label: 'LAN SSH (Loadkit)', state: 'ok', detail: 'Ready. It only listens while Developer access is on.' });

  // The system SSH server: SteamOS updates have removed or stopped it before.
  const sshd = (await quiet('systemctl', ['is-active', 'sshd']))?.trim();
  checks.push(sshd === 'active'
    ? { id: 'sshd', label: 'System SSH server', state: 'ok', detail: 'sshd is running.' }
    : { id: 'sshd', label: 'System SSH server', state: 'warn', detail: sshd ? `sshd is ${sshd}.` : "sshd isn't installed or couldn't be checked.", fix: 'sudo systemctl enable --now sshd' });

  // Tailscale, the default way in from another machine.
  let tailscale: Tailscale = { installed: false, running: false };
  const status = await quiet('tailscale', ['status', '--json']);
  if (status !== null) {
    tailscale = parseTailscaleStatus(status, deps.user);
    const prefs = await quiet('tailscale', ['debug', 'prefs']);
    if (prefs !== null) {
      try { const p = JSON.parse(prefs) as { RunSSH?: unknown }; if (typeof p.RunSSH === 'boolean') tailscale.ssh = p.RunSSH; } catch { /* unknown */ }
    }
  } else if ((await quiet('tailscale', ['version'])) !== null) {
    tailscale = { installed: true, running: false };
  }
  checks.push(!tailscale.installed
    ? { id: 'tailscale', label: 'Tailscale', state: 'fail', detail: "Tailscale isn't installed. See Remote shell for the steps." }
    : !tailscale.running
      ? { id: 'tailscale', label: 'Tailscale', state: 'warn', detail: "Tailscale is installed but not connected.", fix: `sudo tailscale up --qr --operator=${deps.user} --ssh` }
      : tailscale.ssh === false
        ? { id: 'tailscale', label: 'Tailscale', state: 'warn', detail: 'Connected, but Tailscale SSH is off.', fix: 'sudo tailscale set --ssh' }
        : { id: 'tailscale', label: 'Tailscale', state: 'ok', detail: `Connected as ${tailscale.dnsName ?? tailscale.name ?? tailscale.ipv4 ?? 'this device'}.` });

  // Sleep: an idle machine that suspends can't be reached.
  const sleep = (await quiet('systemctl', ['is-enabled', 'sleep.target']))?.trim();
  checks.push(deps.keepAwake()
    ? { id: 'sleep', label: 'Sleep', state: 'ok', detail: 'Keep awake is holding sleep off.' }
    : sleep === 'masked'
      ? { id: 'sleep', label: 'Sleep', state: 'ok', detail: 'Sleep is turned off on this machine.' }
      : { id: 'sleep', label: 'Sleep', state: 'warn', detail: 'This machine can go to sleep when idle. Turn on Keep awake, or set up Wake-on-LAN.' });

  // Controllers, from the gamepad reader Loadkit already runs.
  const pads = deps.controllers();
  checks.push(pads === null
    ? { id: 'controllers', label: 'Controllers', state: 'unknown', detail: "The controller reader isn't running." }
    : pads > 0
      ? { id: 'controllers', label: 'Controllers', state: 'ok', detail: `${pads} controller${pads === 1 ? '' : 's'} connected.` }
      : { id: 'controllers', label: 'Controllers', state: 'warn', detail: 'No controller is connected.' });

  // Wake-on-LAN.
  const wakeOnLan: DoctorReport['wakeOnLan'] = {};
  let route = '';
  try { route = deps.readFile('/proc/net/route'); } catch { /* no route table */ }
  const iface = defaultInterface(route);
  if (iface && SAFE_IFACE.test(iface) && !iface.includes('..')) {
    wakeOnLan.interface = iface;
    try { const mac = deps.readFile(`/sys/class/net/${iface}/address`).trim(); if (/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(mac)) wakeOnLan.mac = mac; } catch { /* unknown */ }
    const eth = await quiet('ethtool', [iface]);
    const wol = eth === null ? undefined : parseWakeOn(eth);
    if (wol) wakeOnLan.wol = wol;
    const wifi = /^wl/.test(iface);
    checks.push(wifi
      ? { id: 'wol', label: 'Wake-on-LAN', state: 'warn', detail: `This machine is on Wi-Fi (${iface}). Wake-on-LAN usually needs a cable.` }
      : wol === undefined
        ? { id: 'wol', label: 'Wake-on-LAN', state: 'unknown', detail: `Couldn't read the Wake-on-LAN setting for ${iface}. Reading it usually needs root.`, fix: `sudo ethtool ${iface}` }
        : wol.includes('g')
          ? { id: 'wol', label: 'Wake-on-LAN', state: 'ok', detail: `On for ${iface}${wakeOnLan.mac ? ` (${wakeOnLan.mac})` : ''}.` }
          : { id: 'wol', label: 'Wake-on-LAN', state: 'warn', detail: `Off for ${iface}. The fix lasts until the next reboot.`, fix: `sudo ethtool -s ${iface} wol g` });
  } else {
    checks.push({ id: 'wol', label: 'Wake-on-LAN', state: 'unknown', detail: 'No network connection found.' });
  }

  return { at: deps.now(), checks, tailscale, wakeOnLan };
}
