import { describe, expect, it, vi } from 'vitest';
import { createMinecraftService } from './index';

const INSTANCES = '/home/deck/.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher/instances';

const deps = (over: Partial<Parameters<typeof createMinecraftService>[0]> = {}) => ({
  platform: 'linux' as NodeJS.Platform,
  home: '/home/deck',
  userData: '/u',
  prismRunner: 'flatpak' as const,
  prismInstalled: true,
  listDirs: (p: string) => (p === INSTANCES ? ['vanilla'] : []),
  readText: (p: string) => (p.endsWith('instance.cfg') ? 'name=Vanilla\n' : null),
  writeText: vi.fn(),
  exists: () => true,
  spawn: vi.fn(),
  ...over,
});

describe('createMinecraftService', () => {
  it('reports prism-not-installed without touching the filesystem', () => {
    const listDirs = vi.fn(() => []);
    const s = createMinecraftService(deps({ prismInstalled: false, listDirs }));
    expect(s.getState().status).toBe('prism-not-installed');
    expect(listDirs).not.toHaveBeenCalled();
  });

  // "Installed but never launched" must read differently from "not installed" — the fix is
  // different (launch it once vs install it).
  it('distinguishes never-launched from not-installed', () => {
    const s = createMinecraftService(deps({ exists: () => false }));
    expect(s.getState().status).toBe('never-launched');
  });

  it('lists instances when Prism is present', () => {
    expect(createMinecraftService(deps()).getState().instances[0]).toMatchObject({ id: 'vanilla' });
  });

  // A silent empty list is indistinguishable from "you have no instances", which sends the
  // operator looking for a Minecraft problem instead of a permissions one.
  it('reports unreadable rather than an empty list when the scan throws', () => {
    const s = createMinecraftService(deps({
      listDirs: () => { throw new Error('EACCES'); },
    }));
    const state = s.getState();
    expect(state.status).toBe('unreadable');
    expect(state.message).toContain('EACCES');
  });

  it('launches through the flatpak command for a world tile', () => {
    const spawn = vi.fn();
    const s = createMinecraftService(deps({ spawn }));
    s.launch({ instanceId: 'vanilla', name: 'V', target: { kind: 'world', world: 'MyBase' } });
    expect(spawn).toHaveBeenCalledWith(
      'flatpak',
      ['run', '--', 'org.prismlauncher.PrismLauncher', '--launch', 'vanilla', '--world', 'MyBase'],
      expect.anything(),
    );
  });

  // Steam shortcut writing is Linux-only (steamLaunchSpec throws otherwise), so the UI must
  // know NOT to offer pinning on a Mac rather than offering it and failing.
  it('reports that tiles cannot be pinned to Steam on macOS', () => {
    const s = createMinecraftService(deps({ platform: 'darwin', prismRunner: 'brew' }));
    expect(s.getState().canPinToSteam).toBe(false);
  });

  it('can pin to Steam on Linux', () => {
    expect(createMinecraftService(deps()).getState().canPinToSteam).toBe(true);
  });

  it('pins a tile and returns the state containing it', () => {
    let stored: string | null = null;
    const s = createMinecraftService(deps({
      writeText: (_p: string, str: string) => { stored = str; },
      readText: (p: string) => (p.endsWith('instance.cfg') ? 'name=Vanilla\n' : stored),
    }));
    const state = s.pin({ instanceId: 'vanilla', name: 'V', target: { kind: 'instance' } });
    expect(state.tiles).toHaveLength(1);
    expect(state.tiles[0]).toMatchObject({ stale: false });
  });

  it('unpins by key', () => {
    let stored: string | null = null;
    const s = createMinecraftService(deps({
      writeText: (_p: string, str: string) => { stored = str; },
      readText: (p: string) => (p.endsWith('instance.cfg') ? 'name=Vanilla\n' : stored),
    }));
    s.pin({ instanceId: 'vanilla', name: 'V', target: { kind: 'instance' } });
    expect(s.unpin('vanilla::instance').tiles).toEqual([]);
  });

  // The reconciler's whole point: a pin whose instance vanished is KEPT and marked, never
  // silently dropped, so the hub can offer to unpin it.
  it('keeps a pin whose instance is gone, marked stale', () => {
    const pinned = JSON.stringify([{ instanceId: 'deleted', name: 'Old', target: { kind: 'instance' } }]);
    const s = createMinecraftService(deps({
      readText: (p: string) => (p.endsWith('instance.cfg') ? 'name=Vanilla\n' : pinned),
    }));
    const state = s.getState();
    expect(state.tiles).toHaveLength(1);
    expect(state.tiles[0].stale).toBe('instance-missing');
  });

  describe('Steam shortcuts follow the pin', () => {
    const withStore = (over = {}) => {
      let stored: string | null = null;
      return deps({
        writeText: (_p: string, str: string) => { stored = str; },
        readText: (p: string) => (p.endsWith('instance.cfg') ? 'name=Vanilla\n' : stored),
        ...over,
      });
    };

    it('writes a Steam shortcut when a tile is pinned', () => {
      const pinToSteam = vi.fn();
      const s = createMinecraftService(withStore({ pinToSteam }));
      const tile = { instanceId: 'vanilla', name: 'My Base', target: { kind: 'world' as const, world: 'MyBase' } };
      s.pin(tile);
      expect(pinToSteam).toHaveBeenCalledWith(tile);
    });

    // The shortcut is keyed by the tile's display NAME, which a key alone does not carry — so
    // the tile has to be resolved before it is removed from the pins file.
    it('passes the whole tile to unpin, not just the key', () => {
      const unpinFromSteam = vi.fn();
      const s = createMinecraftService(withStore({ unpinFromSteam }));
      const tile = { instanceId: 'vanilla', name: 'My Base', target: { kind: 'world' as const, world: 'MyBase' } };
      s.pin(tile);
      s.unpin('vanilla::world::MyBase');
      expect(unpinFromSteam).toHaveBeenCalledWith(tile);
    });

    it('does not touch Steam for a key that was never pinned', () => {
      const unpinFromSteam = vi.fn();
      const s = createMinecraftService(withStore({ unpinFromSteam }));
      s.unpin('nope::instance');
      expect(unpinFromSteam).not.toHaveBeenCalled();
    });

    // Writing shortcuts.vdf is Linux-only; on macOS the callback must never fire even if one
    // is supplied, or the UI's "pinning unavailable" message would be a lie.
    it('never writes a Steam shortcut where pinning is unavailable', () => {
      const pinToSteam = vi.fn();
      const s = createMinecraftService(withStore({ platform: 'darwin', prismRunner: 'brew', pinToSteam }));
      s.pin({ instanceId: 'vanilla', name: 'V', target: { kind: 'instance' } });
      expect(pinToSteam).not.toHaveBeenCalled();
    });

    // The pin must survive a Steam failure: losing both is strictly worse than losing one.
    it('keeps the pin when writing the Steam shortcut throws', () => {
      const s = createMinecraftService(withStore({
        pinToSteam: () => { throw new Error('vdf locked'); },
      }));
      const tile = { instanceId: 'vanilla', name: 'My Base', target: { kind: 'instance' as const } };
      expect(() => s.pin(tile)).toThrow('vdf locked');
      expect(s.getState().tiles).toHaveLength(1);
    });
  });
});
