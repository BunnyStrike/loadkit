import { describe, expect, it } from 'vitest';
import { installIdPath, resetInstallId, resolveInstallId } from './install-id';

const UUID = '3b7e2c1a-1111-4222-8333-444455556666';

describe('resolveInstallId', () => {
  it('mints and persists when absent', () => {
    const writes: string[] = [];
    const r = resolveInstallId({ read: () => null, write: (id) => { writes.push(id); }, generate: () => UUID });
    expect(r).toEqual({ id: UUID, minted: true });
    expect(writes).toEqual([UUID]);
  });
  it('reuses a valid stored id (trimmed) and writes nothing', () => {
    const writes: string[] = [];
    const r = resolveInstallId({ read: () => `${UUID}\n`, write: (id) => { writes.push(id); }, generate: () => 'never' });
    expect(r).toEqual({ id: UUID, minted: false });
    expect(writes).toEqual([]);
  });
  it('regenerates when the stored value is not a UUID', () => {
    const r = resolveInstallId({ read: () => 'garbage', write: () => {}, generate: () => UUID });
    expect(r).toEqual({ id: UUID, minted: true });
  });
  it('resetInstallId writes a fresh id and returns it', () => {
    const writes: string[] = [];
    expect(resetInstallId({ write: (id) => { writes.push(id); }, generate: () => UUID })).toBe(UUID);
    expect(writes).toEqual([UUID]);
  });
  it('path is under loadkit/', () => expect(installIdPath('/u')).toBe('/u/loadkit/telemetry-id'));
});
