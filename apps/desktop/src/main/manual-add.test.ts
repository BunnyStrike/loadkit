import { describe, expect, it } from 'vitest';
import { buildManualGame, manualGamesToInstalled } from './manual-add';
import type { ManualGame } from '../shared/types';

function deps(opts: { exists?: boolean; id?: string } = {}) {
  return {
    exists: (_p: string) => opts.exists ?? true,
    basename: (p: string) => p.split('/').pop()!.replace(/\.[^.]+$/, ''),
    makeId: () => opts.id ?? 'generated-id',
  };
}

describe('buildManualGame', () => {
  it('rejects a non-existent executable', () => {
    const result = buildManualGame({ exec: '/opt/game/run.sh' }, deps({ exists: false }));
    expect(result).toEqual({ ok: false, reason: 'missing-executable' });
  });

  it('derives the name from the basename (extension stripped) when none is given', () => {
    const result = buildManualGame({ exec: '/opt/game/run.sh' }, deps());
    expect(result).toEqual({ ok: true, game: { id: 'generated-id', name: 'run', exec: '/opt/game/run.sh' } });
  });

  it('uses the given name instead of the basename', () => {
    const result = buildManualGame({ exec: '/opt/game/run.sh', name: 'My Game' }, deps());
    expect(result).toEqual({ ok: true, game: { id: 'generated-id', name: 'My Game', exec: '/opt/game/run.sh' } });
  });

  it('uses the injected makeId for the record id', () => {
    const result = buildManualGame({ exec: '/opt/game/run.sh' }, deps({ id: 'uuid-123' }));
    expect(result).toEqual({ ok: true, game: { id: 'uuid-123', name: 'run', exec: '/opt/game/run.sh' } });
  });

  it('two builds with distinct injected ids stay distinct', () => {
    const a = buildManualGame({ exec: '/opt/game/a' }, deps({ id: 'id-a' }));
    const b = buildManualGame({ exec: '/opt/game/b' }, deps({ id: 'id-b' }));
    expect(a.ok && a.game.id).toBe('id-a');
    expect(b.ok && b.game.id).toBe('id-b');
  });
});

describe('manualGamesToInstalled', () => {
  it('maps a ManualGame to an InstalledGame with appId===id, store:manual, installDir===dirname(exec)', () => {
    const games: ManualGame[] = [{ id: 'g1', name: 'My Game', exec: '/opt/game/run.sh' }];
    expect(manualGamesToInstalled(games)).toEqual([
      { appId: 'g1', name: 'My Game', installDir: '/opt/game', store: 'manual' },
    ]);
  });

  it('maps an empty list to an empty list', () => {
    expect(manualGamesToInstalled([])).toEqual([]);
  });

  it('maps multiple records preserving order', () => {
    const games: ManualGame[] = [
      { id: 'g1', name: 'A', exec: '/opt/a/run' },
      { id: 'g2', name: 'B', exec: '/opt/b/run' },
    ];
    expect(manualGamesToInstalled(games).map((g) => g.appId)).toEqual(['g1', 'g2']);
  });
});
