// @vitest-environment node
// gates.test.ts proves each gate never runs its action when the lock says no. This proves index.ts hands every
// launching handler to its gate, with nothing but the sender check ahead of it and the result returned, so a handler
// cannot ignore the answer or start something before the lock has been asked. index.ts is too big to run in a test.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');

/** Everything in the handler registered on `channel` up to the call of its gate. */
function beforeGate(channel: string, gate: string): string {
  const at = source.indexOf(`'${channel}'`);
  if (at < 0) throw new Error(`no handler for ${channel}`);
  const call = source.indexOf(`${gate}(launchBlocked`, at);
  if (call < 0 || call - at > 400) throw new Error(`${channel} does not call ${gate}(launchBlocked ...) at its start`);
  return source.slice(at, call);
}

describe('launch lock gates in main/index.ts', () => {
  const handlers: Array<[string, string]> = [
    ['loadkit:launchGame', 'gateLaunchGame'],
    ['loadkit:launchExternal', 'gateLaunchExternal'],
    ['loadkit:launchApp', 'gateLaunchApp'],
    ['loadkit:benchmark:start', 'gateBenchmarkStart'],
    ['loadkit:applyRecipe', 'gateApplyRecipe'],
    ['loadkit:minecraft:launch', 'gateMinecraftLaunch'],
  ];
  for (const [channel, gate] of handlers) {
    it(`${channel} returns ${gate}(...) with only the sender check ahead of it`, () => {
      const head = beforeGate(channel, gate);
      // The gate's answer is the handler's answer: returned (or the arrow's expression), never dropped.
      expect(head).toMatch(/(=>\s*|return\s+)$/);
      // Nothing else runs first.
      const statements = head.replace(/guardGameRequest\([^)]*\);/g, '').replace(/\/\/.*$/gm, '');
      expect(statements).not.toMatch(/gameLaunching|launchInstalledGame|recordGamePlayed|spawn|launch\(|await |limiterRestoreDone/);
    });
  }

  it('the launchGame side effects (Steam Input hand-off, the launch, the recents line) are all inside the gated function', () => {
    const at = source.indexOf("'loadkit:launchGame'");
    const gate = source.indexOf('gateLaunchGame(launchBlocked', at);
    const end = source.indexOf("'loadkit:getGameRecents'", at);
    expect(source.slice(at, gate)).not.toContain('gameLaunching');
    expect(source.slice(gate, end)).toContain('steamInputArbiter.gameLaunching()');
  });

  it('the mods IPC gets the gated service', () => {
    expect(source).toContain('registerModsIpc(ipcMain, gateModsLaunch(mods, launchBlocked)');
  });

  it('launchBlocked is inert until whenReady wires it, and is wired before the first window is created', () => {
    expect(source).toMatch(/let launchBlocked: \(what: string\) => boolean = \(\) => false;/);
    const wired = source.indexOf('launchBlocked = createLaunchLock(');
    const window = source.indexOf('\n    createWindow();');
    expect(wired).toBeGreaterThan(0);
    expect(window).toBeGreaterThan(wired);
    // ...and before any handler that asks it is registered.
    expect(source.indexOf("'loadkit:launchGame'")).toBeGreaterThan(wired);
  });
});
