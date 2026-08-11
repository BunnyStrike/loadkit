import { describe, expect, it } from 'vitest';
import { assertInstanceId, prismArgs, prismCommand } from './launch';

const tile = (t: Partial<import('./launch').Tile> = {}) =>
  ({ instanceId: 'vanilla', name: 'Vanilla', target: { kind: 'instance' as const }, ...t });

describe('prismArgs', () => {
  it('launches a bare instance', () => {
    expect(prismArgs(tile())).toEqual(['--launch', 'vanilla']);
  });
  it('launches straight into a world', () => {
    expect(prismArgs(tile({ target: { kind: 'world', world: 'MyBase' } })))
      .toEqual(['--launch', 'vanilla', '--world', 'MyBase']);
  });
  it('joins a server on launch', () => {
    expect(prismArgs(tile({ target: { kind: 'server', address: 'play.example.net' } })))
      .toEqual(['--launch', 'vanilla', '--server', 'play.example.net']);
  });
});

describe('prismCommand', () => {
  // Same argv the Steam shortcut uses (Task 4), so the in-app launch and the shortcut cannot drift.
  it('routes a flatpak install through flatpak run', () => {
    expect(prismCommand('flatpak', tile())).toEqual({
      cmd: 'flatpak',
      args: ['run', '--', 'org.prismlauncher.PrismLauncher', '--launch', 'vanilla'],
    });
  });
  it('calls the native binary for a brew install', () => {
    expect(prismCommand('brew', tile())).toEqual({ cmd: 'prismlauncher', args: ['--launch', 'vanilla'] });
  });
});

describe('assertInstanceId', () => {
  // Same posture as assertFlatpakId/assertWingetId: the id reaches a CLI as an argument, so a
  // flag-shaped or whitespace-bearing id must be refused before it is ever spawned.
  it('accepts a real directory-name id', () => {
    expect(() => assertInstanceId('vanilla-1.21')).not.toThrow();
  });
  it.each(['-x', '', '  ', 'a b', '../escape'])('rejects %j', (bad) => {
    expect(() => assertInstanceId(bad)).toThrow(/instance id/);
  });
});
