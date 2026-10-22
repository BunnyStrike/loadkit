import { describe, it, expect } from 'vitest';
import { detectFirewall } from './firewall';

type Call = [string, string[]];
const fakeExec = (script: (file: string, args: string[]) => { stdout?: string; error?: { code?: number | string; stdout?: string } }) => {
  const calls: Call[] = [];
  const exec = async (file: string, args: string[]) => {
    calls.push([file, args]);
    const r = script(file, args);
    if (r.error) throw Object.assign(new Error('failed'), r.error);
    return { stdout: r.stdout ?? '', stderr: '' };
  };
  return { exec, calls };
};

describe('detectFirewall', () => {
  it('active firewalld without the port is blocked, with the firewalld command', async () => {
    const f = fakeExec((file, args) => {
      if (args[0] === '--state') return { stdout: 'running\n' };
      if (args[0] === '--query-port=2222/tcp') return { error: { code: 1, stdout: 'no\n' } };
      return { error: { code: 'ENOENT' } };
    });
    expect(await detectFirewall(f.exec)).toEqual({ blocked: true, command: 'sudo firewall-cmd --add-port=2222/tcp' });
    expect(f.calls).toEqual([['firewall-cmd', ['--state']], ['firewall-cmd', ['--query-port=2222/tcp']]]);
  });
  it('firewalld with the port open is not blocked', async () => {
    const f = fakeExec(a => (a === 'firewall-cmd' ? { stdout: 'yes\n' } : { error: {} }));
    // --state returns "yes" which is not "running": treated as not running, falls through to ufw (errors) -> not blocked.
    expect(await detectFirewall(f.exec)).toEqual({ blocked: false });
    const g = fakeExec((_f, args) => (args[0] === '--state' ? { stdout: 'running\n' } : { stdout: 'yes\n' }));
    expect(await detectFirewall(g.exec)).toEqual({ blocked: false });
  });
  it('inactive firewalld and inactive ufw is not blocked', async () => {
    const f = fakeExec((file, args) => (file === 'firewall-cmd' ? { error: { code: 252, stdout: 'not running\n' } } : args[0] === 'status' ? { stdout: 'Status: inactive\n' } : {}));
    expect(await detectFirewall(f.exec)).toEqual({ blocked: false });
  });
  it('active ufw without a 2222 rule is blocked; with one it is not', async () => {
    const closed = fakeExec(file => (file === 'firewall-cmd' ? { error: { code: 'ENOENT' } } : { stdout: 'Status: active\n\nTo   Action  From\n22/tcp  ALLOW  Anywhere\n' }));
    expect(await detectFirewall(closed.exec)).toEqual({ blocked: true, command: 'sudo ufw allow 2222/tcp' });
    const open = fakeExec(file => (file === 'firewall-cmd' ? { error: { code: 'ENOENT' } } : { stdout: 'Status: active\n\nTo   Action  From\n2222/tcp  ALLOW  Anywhere\n' }));
    expect(await detectFirewall(open.exec)).toEqual({ blocked: false });
  });
  it('commands missing or erroring means not blocked', async () => {
    const f = fakeExec(() => ({ error: { code: 'ENOENT' } }));
    expect(await detectFirewall(f.exec)).toEqual({ blocked: false });
    const needsRoot = fakeExec(file => (file === 'firewall-cmd' ? { error: { code: 'ENOENT' } } : { error: { code: 1, stdout: 'ERROR: You need to be root\n' } }));
    expect(await detectFirewall(needsRoot.exec)).toEqual({ blocked: false });
  });
  it('only ever runs the read-only commands', async () => {
    const f = fakeExec(() => ({ stdout: 'running' }));
    await detectFirewall(f.exec);
    for (const [file, args] of f.calls) {
      expect(['firewall-cmd', 'ufw']).toContain(file);
      expect(args.join(' ')).toMatch(/^(--state|--query-port=2222\/tcp|status)$/);
    }
  });
  it('takes the port to check, defaulting to 2222', async () => {
    const f = fakeExec((_file, args) => {
      if (args[0] === '--state') return { stdout: 'running\n' };
      return { error: { code: 1, stdout: 'no\n' } };
    });
    expect(await detectFirewall(f.exec, 2223)).toEqual({ blocked: true, command: 'sudo firewall-cmd --add-port=2223/tcp' });
    expect(f.calls[1]).toEqual(['firewall-cmd', ['--query-port=2223/tcp']]);
    const u = fakeExec((file) => (file === 'ufw' ? { stdout: 'Status: active\n\n2222/tcp ALLOW Anywhere\n' } : { error: { code: 'ENOENT' } }));
    expect(await detectFirewall(u.exec, 2223)).toEqual({ blocked: true, command: 'sudo ufw allow 2223/tcp' });
    expect(await detectFirewall(u.exec)).toEqual({ blocked: false });
  });
});
