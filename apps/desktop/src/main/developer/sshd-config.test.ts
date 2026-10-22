import { describe, it, expect } from 'vitest';
import { buildRunCommand, buildSshdConfig, findSshd, findSystemdRun } from './sshd-config';

const base = {
  user: 'deck', uid: 1000, dir: '/home/deck/.config/loadkit/developer/ssh',
  authorizedKeysPath: '/home/deck/.config/loadkit/developer/ssh/authorized_keys',
  hostKeyPath: '/home/deck/.config/loadkit/developer/ssh/ssh_host_ed25519_key',
  binDir: '/home/deck/.config/loadkit/developer/bin',
};

describe('buildSshdConfig', () => {
  const lines = buildSshdConfig(base).split('\n');
  it('contains every required setting verbatim', () => {
    for (const l of [
      'Port 2222', 'ListenAddress 0.0.0.0', 'AddressFamily inet',
      'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'PubkeyAuthentication yes',
      'AuthenticationMethods publickey', 'PermitRootLogin no', 'UsePAM no', 'PidFile none', 'LogLevel VERBOSE',
      `HostKey ${base.hostKeyPath}`, `AuthorizedKeysFile ${base.authorizedKeysPath}`,
      'PermitOpen 127.0.0.1:9222', 'AllowTcpForwarding local', 'X11Forwarding no', 'AllowAgentForwarding no', 'PermitTunnel no',
      'AllowUsers deck@10.0.0.0/8 deck@172.16.0.0/12 deck@192.168.0.0/16',
      'SetEnv XDG_RUNTIME_DIR=/run/user/1000 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus PATH=/home/deck/.config/loadkit/developer/bin:/usr/local/bin:/usr/bin:/bin',
    ]) expect(lines).toContain(l);
  });
  it('never enables password style auth', () => {
    const text = buildSshdConfig(base);
    expect(text).not.toMatch(/PasswordAuthentication\s+yes/i);
    expect(text).not.toMatch(/KbdInteractiveAuthentication\s+yes/i);
    expect(text).not.toMatch(/PermitRootLogin\s+(yes|prohibit|without)/i);
    expect(text).not.toMatch(/PermitEmptyPasswords\s+yes/i);
  });
  it('quotes values with spaces and rejects config injection', () => {
    expect(buildSshdConfig({ ...base, hostKeyPath: '/home/a b/key' })).toContain('HostKey "/home/a b/key"');
    expect(() => buildSshdConfig({ ...base, hostKeyPath: '/x\nPermitRootLogin yes' })).toThrow();
    expect(() => buildSshdConfig({ ...base, authorizedKeysPath: '/x/%h/keys' })).toThrow();
    expect(() => buildSshdConfig({ ...base, binDir: '/x"y' })).toThrow();
    expect(() => buildSshdConfig({ ...base, binDir: '/x\\y' })).toThrow();
    expect(() => buildSshdConfig({ ...base, user: 'deck\nAllowUsers *' })).toThrow();
    expect(() => buildSshdConfig({ ...base, user: 'a b' })).toThrow();
    expect(() => buildSshdConfig({ ...base, uid: -1 })).toThrow();
    expect(() => buildSshdConfig({ ...base, uid: 1.5 })).toThrow();
  });
});

describe('buildRunCommand', () => {
  it('builds exactly the transient-unit command', () => {
    expect(buildRunCommand({ sshdPath: '/usr/sbin/sshd', configPath: '/c/sshd_config', secondsLeft: 3600, home: '/home/deck', user: 'deck', path: '/usr/bin:/bin' })).toEqual({
      cmd: 'systemd-run',
      args: ['--user', '--collect', '--quiet', '--unit=loadkit-dev-ssh', '--property=RuntimeMaxSec=3600',
        '--setenv=PATH=/usr/bin:/bin', '--setenv=HOME=/home/deck', '--setenv=USER=deck',
        '/usr/sbin/sshd', '-D', '-e', '-f', '/c/sshd_config'],
    });
  });
  it('rounds up to whole seconds and rejects a non-positive duration', () => {
    expect(buildRunCommand({ sshdPath: '/s', configPath: '/c', secondsLeft: 59.2, home: '/h', user: 'u', path: 'p' }).args).toContain('--property=RuntimeMaxSec=60');
    for (const bad of [0, -5, NaN, Infinity]) expect(() => buildRunCommand({ sshdPath: '/s', configPath: '/c', secondsLeft: bad, home: '/h', user: 'u', path: 'p' })).toThrow();
  });
});

describe('findSshd / findSystemdRun', () => {
  it('prefers /usr/sbin/sshd then /usr/bin/sshd', () => {
    expect(findSshd(() => true)).toBe('/usr/sbin/sshd');
    expect(findSshd(p => p === '/usr/bin/sshd')).toBe('/usr/bin/sshd');
    expect(findSshd(() => false)).toBeNull();
  });
  it('detects systemd-run by path only', () => {
    expect(findSystemdRun(p => p === '/usr/bin/systemd-run')).toBe('/usr/bin/systemd-run');
    expect(findSystemdRun(() => false)).toBeNull();
  });
});
