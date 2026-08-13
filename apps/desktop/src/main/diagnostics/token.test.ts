import { describe, it, expect } from 'vitest';
import { resolveDiagnosticsToken } from './token';

const never = () => { throw new Error('should not have been read'); };

describe('resolveDiagnosticsToken', () => {
  it('uses the environment when it is set', () => {
    expect(resolveDiagnosticsToken({ env: 'env-value', readTokenFile: never })).toBe('env-value');
  });

  it('falls back to the token file when the environment is unset', () => {
    expect(resolveDiagnosticsToken({ env: undefined, readTokenFile: () => 'file-value' }))
      .toBe('file-value');
  });

  // The file is written by hand or scp'd, so it normally ends in a newline.
  it('trims the token file', () => {
    expect(resolveDiagnosticsToken({ env: undefined, readTokenFile: () => '  file-value\n' }))
      .toBe('file-value');
  });

  // Everything below is the inert-without-token guarantee: whatever goes wrong, the answer is
  // "no token", which means the reporter never constructs a request.
  it('is no token when there is no file', () => {
    expect(resolveDiagnosticsToken({ env: undefined, readTokenFile: () => null })).toBeUndefined();
  });

  it('is no token when the file is empty', () => {
    expect(resolveDiagnosticsToken({ env: undefined, readTokenFile: () => '' })).toBeUndefined();
  });

  it('is no token when the file holds only whitespace', () => {
    expect(resolveDiagnosticsToken({ env: undefined, readTokenFile: () => '\n  \t\n' }))
      .toBeUndefined();
  });

  it('is no token, not a throw, when the file cannot be read', () => {
    expect(resolveDiagnosticsToken({
      env: undefined,
      readTokenFile: () => { throw new Error('EACCES'); },
    })).toBeUndefined();
  });

  it('falls through to the file when the environment variable is blank', () => {
    expect(resolveDiagnosticsToken({ env: '   ', readTokenFile: () => 'file-value' }))
      .toBe('file-value');
  });
});
