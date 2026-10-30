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
    // What changes Steam or the system, or opens a page, is held back too.
    ['loadkit:openBattleNet', 'gateLaunchBattleNet'],
    ['loadkit:getBattleNet', 'gateOpenPage'],
    ['loadkit:addToSteam', 'gateAddToSteam'],
    ['loadkit:removeFromSteam', 'gateRemoveFromSteam'],
    ['loadkit:installChrome', 'gateInstallChrome'],
    ['loadkit:installApp', 'gateInstallApp'],
    ['loadkit:uninstallApp', 'gateRemoveApp'],
    ['loadkit:updateApp', 'gateInstallApp'],
    ['loadkit:openAccountPage', 'gateOpenPage'],
    ['loadkit:steam:install', 'gateSteamInstall'],
    ['loadkit:steam:startLink', 'gateSteamStartLink'],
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
    expect(source).toContain('registerModsIpc(ipcMain, gateModsExternal(gateModsLaunch(mods, launchBlocked), launchBlocked)');
  });

  it('every other place main opens a page in the browser asks the lock first', () => {
    // Links the renderer opens, the application menu's site entry, and the Steam account service's own opener.
    expect(source).toMatch(/registerBrowserLinks\(url => \(launchBlocked\(/);
    expect(source).toMatch(/onOpenSite: \(\) => \{ if \(launchBlocked\(/);
    expect(source).toMatch(/openExternal: \(url\) => \(launchBlocked\(/);
  });

  it('no handler registered in main/index.ts calls shell.openExternal, spawn or Steam changes without an entry in this file', () => {
    // A new ipcMain.handle that opens something external has to be gated and listed above (or listed here as safe).
    const SAFE = new Set<string>([
      // Forces Steam Input for a launch already past its gate, and its release on quit: part of the pin, not a new launch.
      'loadkit:launchGame',
    ]);
    const external = /shell\.openExternal|shell\.openPath|installChromeFlatpak|\.addToSteam\(|\.removeFromSteam\(|steamAccount\.install\(/;
    const gated = new Set(handlers.map(([channel]) => channel));
    const open: string[] = [];
    // Each handler's own text: from its channel to the next handler (at most 700 characters).
    for (const part of source.split('ipcMain.handle(').slice(1)) {
      const channel = /^'([^']+)'/.exec(part)?.[1];
      if (channel && external.test(part.slice(0, 700).replace(/^\s*\/\/.*$/gm, '')) && !gated.has(channel) && !SAFE.has(channel)) open.push(channel);
    }
    expect(open).toEqual([]);
  });

  it('the lock is wired to the same boot-scoped flag the channel honours, so a flag left by another boot enables neither', () => {
    expect(source).toContain("const channelWanted = flagState(flagPath) === 'current';");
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
