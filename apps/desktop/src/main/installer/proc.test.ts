import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { isMissingBinary, isMissingBinaryError, probeInstalled, runFailureMessage, runVerb, stderrText } from './proc';

describe('spawnSync contract (the reason this module exists)', () => {
  it('does NOT throw on a missing binary — it returns { status: null, error: ENOENT }', () => {
    // This is the production `run` (main/index.ts injects `(c, a) => spawnSync(c, a)`), so it
    // is the contract every runner must be written against. Asserted here rather than assumed:
    // three runners previously caught a throw that never happens, which made every
    // "package manager is missing" message unreachable.
    let threw = false;
    let result: ReturnType<typeof spawnSync> | undefined;
    try {
      result = spawnSync('loadkit-definitely-not-a-real-binary', ['--version']);
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    expect(result?.status).toBeNull();
    expect((result?.error as NodeJS.ErrnoException | undefined)?.code).toBe('ENOENT');
    expect(isMissingBinary(result as never)).toBe(true);
  });

  it('reports a real non-zero exit with stderr on the result', () => {
    const r = spawnSync('git', ['loadkit-not-a-git-command']);
    expect(r.status).not.toBe(0);
    expect(isMissingBinary(r as never)).toBe(false);
    expect(stderrText(r as never)).toMatch(/not a git command/);
  });
});

describe('isMissingBinaryError', () => {
  it('is false for undefined and for an ordinary error', () => {
    expect(isMissingBinaryError(undefined)).toBe(false);
    expect(isMissingBinaryError(new Error('boom'))).toBe(false);
  });
  it('is true for an ENOENT code and for an ENOENT message', () => {
    expect(isMissingBinaryError(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe(true);
    expect(isMissingBinaryError(new Error('spawn brew ENOENT'))).toBe(true);
  });
});

describe('runFailureMessage', () => {
  it('keeps the plain "exited <n>" form when there is no stderr', () => {
    expect(runFailureMessage('flatpak update', { status: 1 })).toBe('flatpak update exited 1');
  });
  it('appends stderr when the child produced any', () => {
    expect(runFailureMessage('brew install', { status: 1, stderr: '  Error: no cask\n' }))
      .toBe('brew install exited 1: Error: no cask');
  });
  it('never reports "exited null" — a child with no exit status did not run to completion', () => {
    expect(runFailureMessage('winget install', { status: null })).toBe('winget install did not run to completion');
    expect(runFailureMessage('winget install', { status: null, error: new Error('killed') }))
      .toBe('winget install did not run to completion: killed');
  });
});

describe('runVerb / probeInstalled', () => {
  const missing = 'PM is missing';
  const enoent = { status: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }) };

  it('returns the named message instead of a generic failure', () => {
    expect(runVerb('pm install', missing, () => enoent)).toEqual({ ok: false, error: missing });
  });
  it('returns ok on exit 0', () => {
    expect(runVerb('pm install', missing, () => ({ status: 0 }))).toEqual({ ok: true });
  });
  it('throws the named message from a probe rather than answering false', () => {
    expect(() => probeInstalled('pm list', missing, () => enoent)).toThrow(missing);
  });
  it('probes true/false from the exit code', () => {
    expect(probeInstalled('pm list', missing, () => ({ status: 0 }))).toBe(true);
    expect(probeInstalled('pm list', missing, () => ({ status: 1 }))).toBe(false);
  });
});
