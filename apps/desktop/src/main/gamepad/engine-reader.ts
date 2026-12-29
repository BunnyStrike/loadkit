// Controller input from loadkit-engine, the Rust sidecar (crates/engine). This side is a thin bridge: it starts the
// process, hands on each intent, and keeps the last counters for the diagnostics snapshot. The engine ends when its
// stdin closes, so it can neither hold up our exit nor outlive us.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { GamepadReaderSnapshot } from '../../shared/types';
import type { EvdevGamepadReaderHandle } from './index';
import type { GamepadReaderDeps, IntentListener } from './reader';
import { ENGINE_PROTOCOL, parseEngineLine, type EngineMessage, type EnginePad } from './engine-protocol';

/** The parts of a ChildProcess used here, so a test can stand in for one. */
export interface EngineProcess {
  stdin: Writable;
  stdout: Readable;
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'exit', cb: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

export interface EngineReaderDeps {
  start(): EngineProcess;
  steamSlotFile: string | null;
  debug: boolean;
  log(msg: string): void;
  onIntent: IntentListener;
  onDevicesChanged?: GamepadReaderDeps['onDevicesChanged'];
  /** The engine can't be used. Called once, after which this reader does nothing more. */
  onGiveUp(reason: string): void;
}

/** How long the engine has to answer the handshake. */
export const HANDSHAKE_MS = 3000;
/** Waits before each restart. An engine that dies again after the last one is given up on. */
export const RESTART_AFTER_MS = [100, 1000, 3000];
/** Having run this long, a crash counts as the first again. */
export const HEALTHY_MS = 60_000;

const HELLO = 1;
const START = 2;

export function spawnEngine(binary: string): EngineProcess {
  return spawn(binary, ['serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
}

const emptyState = (): Omit<GamepadReaderSnapshot, 'devices'> => ({
  eventsRead: 0, intentsEmitted: 0, lastIntent: null, lastEventAt: null, errors: 0, lastError: null,
  rescans: 0, lastRescanAt: null, staleHoldReleases: 0, streamEnds: 0,
});

export function createEngineReader(deps: EngineReaderDeps): EvdevGamepadReaderHandle {
  let devices: EnginePad[] = [];
  let state = emptyState();
  let current: EngineProcess | null = null;
  let done = false;
  let crashes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => { if (timer) clearTimeout(timer); timer = null; };
  const setDevices = (next: EnginePad[]) => {
    devices = next;
    try { deps.onDevicesChanged?.(next); } catch { /* an observer must never break input */ }
  };

  function giveUp(reason: string): void {
    if (done) return;
    stop();
    deps.onGiveUp(reason);
  }

  function launch(): void {
    timer = null;
    let engine: EngineProcess;
    try {
      engine = deps.start();
    } catch (err) {
      return giveUp(String(err));
    }
    current = engine;
    const startedAt = Date.now();
    const send = (id: number, method: string, params: object) => engine.stdin.write(`${JSON.stringify({ id, method, params })}\n`);

    engine.on('error', (err) => { if (current === engine) giveUp(err.message); });
    // Writing to an engine that just died; its exit is handled below.
    engine.stdin.on('error', () => undefined);
    engine.on('exit', (code, signal) => {
      if (done || current !== engine) return;
      current = null;
      clearTimer();
      setDevices([]);
      if (Date.now() - startedAt >= HEALTHY_MS) crashes = 0;
      const wait = RESTART_AFTER_MS[crashes++];
      const how = `loadkit-engine exited (${signal ?? code})`;
      if (wait === undefined) return giveUp(how);
      deps.log(`[gamepad] ${how}, restarting in ${wait} ms`);
      timer = setTimeout(launch, wait);
    });
    createInterface({ input: engine.stdout }).on('line', (line) => {
      if (done || current !== engine) return;
      const message = parseEngineLine(line);
      if (message) receive(message, send);
    });

    timer = setTimeout(() => giveUp('loadkit-engine did not answer'), HANDSHAKE_MS);
    send(HELLO, 'v1.engine.hello', {});
  }

  function receive(message: EngineMessage, send: (id: number, method: string, params: object) => void): void {
    if ('id' in message) {
      if ('error' in message) return giveUp(`loadkit-engine: ${message.error.message}`);
      if (message.id === HELLO) {
        clearTimer();
        const { protocol, version } = message.result;
        if (protocol !== ENGINE_PROTOCOL) return giveUp(`loadkit-engine ${String(version)} speaks protocol ${String(protocol)}, not ${ENGINE_PROTOCOL}`);
        deps.log(`[gamepad] loadkit-engine ${String(version)} is reading the controllers`);
        send(START, 'v1.input.start', { debug: deps.debug, ...(deps.steamSlotFile ? { steamSlotFile: deps.steamSlotFile } : {}) });
      }
      return;
    }
    switch (message.event) {
      case 'v1.input.intent': {
        const { intent, sources } = message.params;
        // The engine's own counters follow at most a second later; "has any press arrived" can't wait for them.
        state = { ...state, intentsEmitted: state.intentsEmitted + 1, lastIntent: { intent, at: Date.now() } };
        return deps.onIntent(intent, sources);
      }
      case 'v1.input.devices': return setDevices(message.params.devices);
      case 'v1.input.state': state = message.params; return;
      case 'v1.engine.log': return deps.log(message.params.message);
    }
  }

  function stop(): void {
    done = true;
    clearTimer();
    const engine = current;
    current = null;
    devices = [];
    if (!engine) return;
    engine.stdin.end();
    // The closed stdin already ends it. This is for one that hangs.
    setTimeout(() => engine.kill('SIGKILL'), 1000).unref();
  }

  launch();
  return {
    stop,
    getState: () => ({ devices: devices.map(({ path, name }) => ({ path, name })), ...state }),
    steamPadOpen: () => devices.some((d) => d.vendor === '28de' && d.product === '11ff'),
  };
}
