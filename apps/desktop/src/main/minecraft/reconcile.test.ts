import { describe, expect, it } from 'vitest';
import { reconcileTiles } from './reconcile';

const inst = (id: string, worlds: string[] = []) => ({ id, name: id, worlds });
const tile = (instanceId: string, world?: string) => ({
  instanceId, name: instanceId,
  target: world ? { kind: 'world' as const, world } : { kind: 'instance' as const },
});

describe('reconcileTiles', () => {
  it('marks a live tile not stale', () => {
    expect(reconcileTiles([tile('a', 'W')], [inst('a', ['W'])])[0].stale).toBe(false);
  });

  // Never silently drop a pin — the player chose it, and a vanished tile reads as a bug.
  it('KEEPS a tile whose instance is gone, marked stale', () => {
    const out = reconcileTiles([tile('gone')], [inst('a')]);
    expect(out).toHaveLength(1);
    expect(out[0].stale).toBe('instance-missing');
  });

  it('marks a tile whose world was renamed or deleted', () => {
    expect(reconcileTiles([tile('a', 'Old')], [inst('a', ['New'])])[0].stale).toBe('world-missing');
  });

  // A server address cannot be checked from disk, so it is never called stale on that basis.
  it('never marks a server tile stale for a missing world', () => {
    const server = { instanceId: 'a', name: 'SMP', target: { kind: 'server' as const, address: 'x.net' } };
    expect(reconcileTiles([server], [inst('a')])[0].stale).toBe(false);
  });
});
