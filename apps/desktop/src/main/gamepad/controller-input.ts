// Chooses who reads the controllers on Linux: loadkit-engine (engine-reader.ts), or the reader built into this process
// (reader.ts).
//
// The engine is off until it has passed on a Steam Machine (LOAD-165). Turn it on for one machine by creating an empty
// file called `engine-input` in LoadKit's data folder, or for one run with LOADKIT_ENGINE_INPUT=1 (0 forces it off).
// If the engine can't start or keeps crashing, the built-in reader takes over, so a pad always works.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EvdevGamepadReaderHandle } from './index';
import type { GamepadReaderDeps } from './reader';

export const ENGINE_INPUT_FLAG = 'engine-input';

export function engineInputWanted(d: { platform: NodeJS.Platform; env: Record<string, string | undefined>; userData: string }): boolean {
  if (d.platform !== 'linux') return false;
  const forced = d.env['LOADKIT_ENGINE_INPUT'];
  if (forced === '1' || forced === '0') return forced === '1';
  return existsSync(join(d.userData, ENGINE_INPUT_FLAG));
}

/** The packaged app carries the engine in its resources; a dev run uses `cargo build`'s. */
export function engineBinary(d: { packaged: boolean; resourcesPath: string; appPath: string }): string {
  return d.packaged
    ? join(d.resourcesPath, 'engine', 'loadkit-engine')
    : join(d.appPath, '..', '..', 'target', 'debug', 'loadkit-engine');
}

type DevicesChanged = NonNullable<GamepadReaderDeps['onDevicesChanged']>;

export interface ControllerInputDeps {
  /** Null when the engine isn't wanted. */
  engine: ((onDevicesChanged: DevicesChanged, onGiveUp: (reason: string) => void) => EvdevGamepadReaderHandle) | null;
  builtIn(onDevicesChanged: DevicesChanged): EvdevGamepadReaderHandle;
  onDevicesChanged: DevicesChanged;
  /** True while the engine has a pad open. The renderer then ignores Chromium's copy of the same presses, which can
   *  carry a different meaning (LOAD-152, LOAD-161). */
  onEngineOwnsPads(owns: boolean): void;
  log(msg: string): void;
}

export function createControllerInput(deps: ControllerInputDeps): EvdevGamepadReaderHandle {
  let reader: EvdevGamepadReaderHandle | null = null;
  let stopped = false;
  let gaveUp = false;
  let owns = false;
  const setOwns = (next: boolean) => {
    if (next === owns) return;
    owns = next;
    deps.onEngineOwnsPads(next);
  };
  const useBuiltIn = () => { reader = deps.builtIn(deps.onDevicesChanged); };

  if (deps.engine) {
    const engine = deps.engine(
      (devices) => { setOwns(devices.length > 0); deps.onDevicesChanged(devices); },
      (reason) => {
        if (stopped) return;
        gaveUp = true;
        deps.log(`[gamepad] using the built-in reader: ${reason}`);
        setOwns(false);
        useBuiltIn();
      },
    );
    // It can give up before it returns, when the process can't be started at all.
    if (!gaveUp) reader = engine;
  } else {
    useBuiltIn();
  }

  return {
    stop: () => { stopped = true; reader?.stop(); },
    getState: () => reader!.getState(),
    steamPadOpen: () => reader!.steamPadOpen(),
  };
}
