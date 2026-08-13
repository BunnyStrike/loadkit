import { describe, it, expect } from 'vitest';
import { resolveDeviceId } from './device-id';

describe('resolveDeviceId', () => {
  it('reuses a stored id', () => {
    const written: string[] = [];
    const id = resolveDeviceId({
      read: () => 'existing-id',
      write: (v) => { written.push(v); },
      generate: () => 'generated-id',
    });
    expect(id).toBe('existing-id');
    expect(written).toEqual([]);
  });

  it('generates and persists on first run', () => {
    const written: string[] = [];
    const id = resolveDeviceId({
      read: () => null,
      write: (v) => { written.push(v); },
      generate: () => 'generated-id',
    });
    expect(id).toBe('generated-id');
    expect(written).toEqual(['generated-id']);
  });

  // A device that cannot persist its id would otherwise look like a new device on every
  // launch, which turns a per-device row cap into an unbounded table.
  it('still returns an id when persisting fails', () => {
    const id = resolveDeviceId({
      read: () => null,
      write: () => { throw new Error('read-only fs'); },
      generate: () => 'generated-id',
    });
    expect(id).toBe('generated-id');
  });

  it('ignores an unusable stored value', () => {
    const id = resolveDeviceId({
      read: () => '',
      write: () => {},
      generate: () => 'generated-id',
    });
    expect(id).toBe('generated-id');
  });
});
