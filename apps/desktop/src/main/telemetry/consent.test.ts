import { describe, expect, it } from 'vitest';
import { loadConsent, saveConsent, telemetryStatePath } from './consent';

const now = () => '2026-09-06T12:00:00.000Z';

describe('loadConsent', () => {
  it('missing, corrupt, wrong-shaped or throwing reads are undecided', () => {
    expect(loadConsent(() => null, 'p')).toEqual({ decided: false });
    expect(loadConsent(() => '{nope', 'p')).toEqual({ decided: false });
    expect(loadConsent(() => JSON.stringify({ decided: 'yes', enabled: true }), 'p')).toEqual({ decided: false });
    expect(loadConsent(() => JSON.stringify({ decided: true, enabled: 'true', decidedAt: now() }), 'p')).toEqual({ decided: false });
    expect(loadConsent(() => { throw new Error('EACCES'); }, 'p')).toEqual({ decided: false });
  });
  it('reads a decided state with literal booleans only', () => {
    expect(loadConsent(() => JSON.stringify({ decided: true, enabled: false, decidedAt: now() }), 'p')).toEqual({ decided: true, enabled: false, decidedAt: now() });
  });
});

describe('saveConsent', () => {
  it('writes the decided shape and returns it', () => {
    let written = '';
    const s = saveConsent((_p, txt) => { written = txt; }, 'p', true, now);
    expect(s).toEqual({ decided: true, enabled: true, decidedAt: now() });
    expect(JSON.parse(written)).toEqual(s);
  });
  it('lets a write error propagate', () => {
    expect(() => saveConsent(() => { throw new Error('ENOSPC'); }, 'p', true, now)).toThrow('ENOSPC');
  });
  it('path is under loadkit/', () => expect(telemetryStatePath('/u')).toBe('/u/loadkit/telemetry.json'));
});
