import { describe, it, expect } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import { isPrivateIPv4, privateIPv4 } from './network';

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '', internal, cidr: null });
const v6 = (address: string): NetworkInterfaceInfo => ({ address, netmask: 'ffff::', family: 'IPv6', mac: '', internal: false, cidr: null, scopeid: 0 });

describe('privateIPv4', () => {
  it('picks 192.168.1.20 over a CGNAT address', () => {
    expect(privateIPv4({ tailscale0: [v4('100.64.1.2')], wlan0: [v4('192.168.1.20')] })).toBe('192.168.1.20');
  });
  it('ignores loopback, IPv6 and link-local', () => {
    expect(privateIPv4({ lo: [v4('127.0.0.1', true), v6('fd00::1')], eth0: [v4('169.254.3.4')] })).toBeNull();
  });
  it('ignores internal interfaces even with a private address', () => {
    expect(privateIPv4({ eth0: [v4('192.168.1.7', true)] })).toBeNull();
  });
  it('returns null with only public or CGNAT addresses', () => {
    expect(privateIPv4({ a: [v4('8.8.8.8')], b: [v4('100.64.0.9')], c: [v4('172.32.0.1')], d: [v4('11.0.0.1')] })).toBeNull();
  });
  it('accepts 10/8 and 172.16/12 edges, tolerates numeric family and undefined entries', () => {
    expect(privateIPv4({ a: [v4('10.0.0.5')] })).toBe('10.0.0.5');
    expect(privateIPv4({ a: [v4('172.16.0.1')] })).toBe('172.16.0.1');
    expect(privateIPv4({ a: [v4('172.31.255.254')] })).toBe('172.31.255.254');
    expect(privateIPv4({ x: undefined, a: [{ ...v4('192.168.0.9'), family: 4 as unknown as 'IPv4' }] })).toBe('192.168.0.9');
  });
});

describe('privateIPv4 skips virtual interfaces', () => {
  it.each([['docker0', '172.17.0.1'], ['virbr0', '192.168.122.1'], ['tun0', '10.8.0.2'], ['br-1a2b', '172.18.0.1'], ['veth12', '10.1.1.1'],
    ['tap0', '10.2.2.2'], ['wg0', '10.6.0.2'], ['tailscale0', '10.9.9.9'], ['ztabcd', '10.147.17.2']])('%s is not chosen', (name, ip) => {
    expect(privateIPv4({ [name]: [v4(ip)] })).toBeNull();
    expect(privateIPv4({ [name]: [v4(ip)], wlan0: [v4('192.168.1.20')] })).toBe('192.168.1.20');
  });
  const route = (iface: string) => `Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\nlo\t0000007F\t00000000\t0001\t0\t0\t0\t000000FF\n${iface}\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\n`;
  it('prefers the interface carrying the default route', () => {
    const ifs = { eth0: [v4('10.0.0.5')], wlan0: [v4('192.168.1.20')] };
    expect(privateIPv4(ifs)).toBe('10.0.0.5');
    expect(privateIPv4(ifs, () => route('wlan0'))).toBe('192.168.1.20');
  });
  it('falls back to the filtered list when the route is unreadable or unusable', () => {
    const ifs = { eth0: [v4('10.0.0.5')], wlan0: [v4('192.168.1.20')] };
    expect(privateIPv4(ifs, () => { throw new Error('nope'); })).toBe('10.0.0.5');
    expect(privateIPv4(ifs, () => route('tun0'))).toBe('10.0.0.5');
    expect(privateIPv4(ifs, () => 'garbage')).toBe('10.0.0.5');
  });
});

describe('isPrivateIPv4', () => {
  it('is strict', () => {
    expect(isPrivateIPv4('192.168.1.5')).toBe(true);
    expect(isPrivateIPv4('192.169.1.5')).toBe(false);
    expect(isPrivateIPv4('172.15.0.1')).toBe(false);
    expect(isPrivateIPv4('10.1.2')).toBe(false);
    expect(isPrivateIPv4('10.1.2.256')).toBe(false);
    expect(isPrivateIPv4('10.1.2.3.4')).toBe(false);
    expect(isPrivateIPv4('::ffff:10.0.0.1')).toBe(false);
    expect(isPrivateIPv4('010.0.0.1')).toBe(false);
  });
});
