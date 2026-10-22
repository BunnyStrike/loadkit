import { describe, it, expect } from 'vitest';
import { devtoolsSwitches, tunnelCommand, diagnosticsDeveloperFields } from './devtools';
import type { DeveloperFile } from './store';

const f = (over: Partial<DeveloperFile>): DeveloperFile => ({ unlocked: true, devtools: false, history: [], ...over });

describe('devtoolsSwitches', () => {
  it('truth table: devtools x keepUntil missing/past/future', () => {
    const NOW = 1000;
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 2000 }), NOW)).toEqual([['remote-debugging-port', '9222']]);
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 500 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 1000 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: true }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: false, relaunchKeepUntil: 2000 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: false }), NOW)).toEqual([]);
  });
  it('the only switch is the port: no remote-debugging-address, so Chromium binds 127.0.0.1', () => {
    const s = devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 2000 }), 0);
    expect(s.map(([k]) => k)).toEqual(['remote-debugging-port']);
  });
});

describe('helpers', () => {
  it('tunnel command forwards 9222 to localhost over port 2222', () => {
    expect(tunnelCommand('deck', '192.168.1.20')).toBe('ssh -p 2222 -L 9222:127.0.0.1:9222 deck@192.168.1.20');
  });
  it('the diagnostics snapshot gets developerAccess and nothing else', () => {
    expect(diagnosticsDeveloperFields(true)).toEqual({ developerAccess: true });
    expect(diagnosticsDeveloperFields(false)).toEqual({ developerAccess: false });
  });
});
