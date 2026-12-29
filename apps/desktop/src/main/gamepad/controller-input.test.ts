// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createControllerInput, ENGINE_INPUT_FLAG, engineBinary, engineInputWanted } from './controller-input';
import type { EvdevGamepadReaderHandle } from './index';

const pad = { path: '/dev/input/event20', name: 'pad', vendor: '28de', product: '11ff' };
const handle = (name: string) => ({ stop: vi.fn(), getState: () => name, steamPadOpen: () => false }) as unknown as EvdevGamepadReaderHandle;
type Engine = NonNullable<Parameters<typeof createControllerInput>[0]['engine']>;

function setup(engine: Engine | null) {
  const deps = { engine, builtIn: vi.fn(() => handle('built-in')), onDevicesChanged: vi.fn(), onEngineOwnsPads: vi.fn(), log: vi.fn() };
  return { deps, input: createControllerInput(deps) };
}

describe('engineInputWanted', () => {
  it('is off until the flag file exists, and the environment wins over the file', () => {
    const userData = mkdtempSync(join(tmpdir(), 'engine-input-'));
    const wanted = (env = {}, platform: NodeJS.Platform = 'linux') => engineInputWanted({ platform, env, userData });
    expect(wanted()).toBe(false);
    expect(wanted({ LOADKIT_ENGINE_INPUT: '1' })).toBe(true);
    writeFileSync(join(userData, ENGINE_INPUT_FLAG), '');
    expect(wanted()).toBe(true);
    expect(wanted({ LOADKIT_ENGINE_INPUT: '0' })).toBe(false);
    expect(wanted({ LOADKIT_ENGINE_INPUT: '1' }, 'darwin')).toBe(false);
  });
});

it('finds the engine in the package, or in the dev build', () => {
  expect(engineBinary({ packaged: true, resourcesPath: '/app/resources', appPath: '/x' })).toBe('/app/resources/engine/loadkit-engine');
  expect(engineBinary({ packaged: false, resourcesPath: '/x', appPath: '/repo/apps/desktop' })).toBe('/repo/target/debug/loadkit-engine');
});

describe('createControllerInput', () => {
  it('uses the built-in reader when the engine is off', () => {
    const { input, deps } = setup(null);
    expect(input.getState()).toBe('built-in');
    expect(deps.onEngineOwnsPads).not.toHaveBeenCalled();
  });

  it('says the engine owns the pads only while it has one open', () => {
    let changed!: Parameters<Engine>[0];
    const { input, deps } = setup((onDevicesChanged) => { changed = onDevicesChanged; return handle('engine'); });
    expect(input.getState()).toBe('engine');
    expect(deps.builtIn).not.toHaveBeenCalled();
    changed([]);
    changed([pad]);
    changed([pad, pad]);
    changed([]);
    expect(deps.onEngineOwnsPads.mock.calls).toEqual([[true], [false]]);
    expect(deps.onDevicesChanged).toHaveBeenCalledTimes(4);
  });

  it('falls back to the built-in reader when the engine gives up, even before it has started', () => {
    let giveUp!: Parameters<Engine>[1];
    const later = setup((onDevicesChanged, onGiveUp) => { giveUp = onGiveUp; onDevicesChanged([pad]); return handle('engine'); });
    giveUp('it crashed');
    expect(later.input.getState()).toBe('built-in');
    expect(later.deps.onEngineOwnsPads).toHaveBeenLastCalledWith(false);

    const atOnce = setup((_, onGiveUp) => { onGiveUp('ENOENT'); return handle('engine'); });
    expect(atOnce.input.getState()).toBe('built-in');
  });

  it('starts nothing after stop', () => {
    let giveUp!: Parameters<Engine>[1];
    const { input, deps } = setup((_, onGiveUp) => { giveUp = onGiveUp; return handle('engine'); });
    input.stop();
    giveUp('late');
    expect(deps.builtIn).not.toHaveBeenCalled();
  });
});
