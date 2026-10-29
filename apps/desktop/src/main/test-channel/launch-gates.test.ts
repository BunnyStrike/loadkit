// @vitest-environment node
// Every way main can start something external for the person (a game, a mod, an app, a benchmark run, a recipe fix
// that precedes a launch) must ask the launch lock first. index.ts is too big to run in a test, so this reads it:
// each handler below has to call `launchBlocked(` before anything else in its body.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');

/** The text of an `ipcMain.handle('<channel>'` call's first lines. */
function handlerHead(channel: string, lines = 6): string {
  const at = source.indexOf(`ipcMain.handle('${channel}'`);
  if (at < 0) throw new Error(`no handler for ${channel}`);
  return source.slice(at).split('\n').slice(0, lines).join('\n');
}

describe('launch lock gates in main/index.ts', () => {
  for (const channel of [
    'loadkit:launchGame',
    'loadkit:launchExternal',
    'loadkit:launchApp',
    'loadkit:benchmark:start',
    'loadkit:applyRecipe',
  ]) {
    it(`${channel} asks the lock first`, () => {
      expect(handlerHead(channel)).toContain('launchBlocked(');
    });
  }

  it('the Minecraft tile launch asks the lock first', () => {
    const at = source.indexOf("'loadkit:minecraft:launch'");
    expect(source.slice(at, at + 400)).toContain('launchBlocked(');
  });

  it('the mods IPC gets a launch that asks the lock first', () => {
    const at = source.indexOf('registerModsIpc(ipcMain');
    expect(source.slice(at - 600, at + 200)).toContain('launchBlocked(');
  });

  it('launchBlocked is inert until whenReady wires it', () => {
    expect(source).toMatch(/let launchBlocked: \(what: string\) => boolean = \(\) => false;/);
  });
});
