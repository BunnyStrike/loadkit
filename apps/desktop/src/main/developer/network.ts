import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

/** Strict dotted-quad parse: exactly four decimal octets, no leading zeros, 0-255. */
function octets(ip: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  for (let i = 0; i < 4; i++) {
    if (parts[i]! > 255 || (m[i + 1]!.length > 1 && m[i + 1]!.startsWith('0'))) return null;
  }
  return parts as [number, number, number, number];
}

/** RFC 1918 only: 10/8, 172.16/12, 192.168/16. CGNAT (100.64/10), link-local and loopback are not
 *  "a home network". */
export function isPrivateIPv4(ip: string): boolean {
  const o = octets(ip);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Container, VM, VPN and overlay interfaces are not "the home network". Node reports many of
 *  them (docker0, virbr0, veth*) as `internal: false`, so they are excluded by name. */
const VIRTUAL_IFACE = /^(docker|br-|virbr|veth|tun|tap|wg|tailscale|zt)/i;

/** The interface carrying the default route, from /proc/net/route text (`Iface Destination ...
 *  Mask`), or null. First default entry wins. */
function defaultRouteInterface(routeText: string): string | null {
  for (const line of routeText.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 8 && cols[1] === '00000000' && cols[7] === '00000000') return cols[0]!;
  }
  return null;
}

/** First non-internal, non-virtual IPv4 in a private range, else null. The default-route
 *  interface wins when `readRoute` can read it cheaply (injected; any failure falls back to
 *  interface order). */
export function privateIPv4(interfaces: Interfaces = networkInterfaces(), readRoute?: () => string): string | null {
  const candidates: Array<{ name: string; address: string }> = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const i of infos ?? []) {
      // Node 18.0-18.3 reported the family as the number 4.
      const v4 = i.family === 'IPv4' || (i.family as unknown) === 4;
      if (v4 && !i.internal && isPrivateIPv4(i.address)) candidates.push({ name, address: i.address });
    }
  }
  if (readRoute) {
    try {
      const via = defaultRouteInterface(readRoute());
      const preferred = via ? candidates.find(c => c.name === via) : undefined;
      if (preferred) return preferred.address;
    } catch { /* fall back to interface order */ }
  }
  return candidates[0]?.address ?? null;
}
