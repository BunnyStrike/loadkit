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

/** First non-internal IPv4 in a private range, in interface order, else null. */
export function privateIPv4(interfaces: Interfaces = networkInterfaces()): string | null {
  for (const infos of Object.values(interfaces)) {
    for (const i of infos ?? []) {
      // Node 18.0-18.3 reported the family as the number 4.
      const v4 = i.family === 'IPv4' || (i.family as unknown) === 4;
      if (v4 && !i.internal && isPrivateIPv4(i.address)) return i.address;
    }
  }
  return null;
}
