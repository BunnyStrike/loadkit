// Controller input from loadkit-engine, the Rust sidecar (crates/engine). This side is a thin bridge: it starts the
// process, hands on each intent, and keeps the last counters for the diagnostics snapshot. The engine ends when its
// stdin closes, so it can neither hold up our exit nor outlive us.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { GamepadReaderSnapshot } from '../../shared/types';
import type { GateReason } from './game-gate';
import type { EvdevGamepadReaderHandle } from './index';
import type { GamepadReaderDeps, IntentListener } from './reader';
import { ENGINE_PROTOCOL, parseEngineLine, type EngineMessage, type EnginePad, type EngineSteamInput } from './engine-protocol';

/** The parts of a ChildProcess used here, so a test can stand in for one. */
export interface EngineProcess {
  stdin: Writable;
  stdout: Readable;
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'exit', cb: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

/** Sends the engine a request. Null when it refused, went away or took too long; never rejects. */
export type EngineCall = (method: string, params?: object) => Promise<Record<string, unknown> | null>;

/** The Steam handoff, when the engine does it (steam/handoff.ts). */
export interface EngineSession {
  /** For `v1.session.start`, asked for each time an engine starts. */
  params(): object;
  onUp(call: EngineCall): void;
  /** The engine is gone. Another may follow, with its own onUp. */
  onDown(): void;
  /** A press that belongs to what is in front of LoadKit. */
  onHeld: IntentListener;
  onGate(held: boolean, via: 'gamescope' | 'focus' | 'failed', why: GateReason): void;
  onSteamInput(told: EngineSteamInput): void;
}

export interface EngineReaderDeps {
  start(): EngineProcess;
  steamSlotFile: string | null;
  debug: boolean;
  log(msg: string): void;
  onIntent: IntentListener;
  onDevicesChanged?: GamepadReaderDeps['onDevicesChanged'];
  /** Null leaves the Steam handoff to this process. */
  session?: EngineSession | null;
  /** The engine can't be used. Called once, after which this reader does nothing more. */
  onGiveUp(reason: string): void;
  /** CLOCK_MONOTONIC milliseconds, the clock the engine stamps intents with. */
  now?(): number;
}

/** How often the watchdog looks. It counts its own ticks with nothing heard, not time: when this process stalls, the
 *  ticks stall too, so a slow app start is never mistaken for a dead engine. */
export const TICK_MS = 1000;
/** Silent ticks allowed before the handshake is answered. */
export const HANDSHAKE_TICKS = 3;
/** And after it. A healthy engine sends its counters at least every 3 seconds. */
export const SILENT_TICKS = 10;
/** A repeat this old was queued while this process was busy; acting on it now would overshoot. Presses always count. */
export const STALE_REPEAT_MS = 200;
/** Waits before each restart. An engine that dies again after the last one is given up on. */
export const RESTART_AFTER_MS = [100, 1000, 3000];
/** Having run this long, a crash counts as the first again. */
export const HEALTHY_MS = 60_000;

const HELLO = 1;
const START = 2;
const SESSION = 3;
const FIRST_CALL = 10;
export const CALL_TIMEOUT_MS = 1500;

export function spawnEngine(binary: string): EngineProcess {
  const child = spawn(binary, ['serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
  // Out of file descriptors, Node hands back a child with no pipes and reports the error later.
  if (!child.stdin || !child.stdout) {
    child.on('error', () => undefined);
    throw new Error('loadkit-engine could not be started');
  }
  return child;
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
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let sessionUp = false;
  let nextCall = FIRST_CALL;
  const waiting = new Map<number, (result: Record<string, unknown> | null) => void>();
  const now = deps.now ?? (() => Number(process.hrtime.bigint() / 1_000_000n));

  const clearTimers = () => {
    if (timer) clearTimeout(timer);
    if (watchdog) clearInterval(watchdog);
    timer = watchdog = null;
  };
  const setDevices = (next: EnginePad[]) => {
    devices = next;
    try { deps.onDevicesChanged?.(next); } catch { /* an observer must never break input */ }
  };

  function sessionDown(): void {
    for (const answer of [...waiting.values()]) answer(null);
    if (!sessionUp) return;
    sessionUp = false;
    deps.session?.onDown();
  }

  function giveUp(reason: string): void {
    if (done) return;
    // This process takes the handoff over, so the engine must not let go of Steam's pin as it ends.
    if (sessionUp) current?.stdin.write(`${JSON.stringify({ id: nextCall++, method: 'v1.session.stop', params: {} })}\n`);
    stop();
    sessionDown();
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
      clearTimers();
      setDevices([]);
      sessionDown();
      if (Date.now() - startedAt >= HEALTHY_MS) crashes = 0;
      const wait = RESTART_AFTER_MS[crashes++];
      const how = `loadkit-engine exited (${signal ?? code})`;
      if (wait === undefined) return giveUp(how);
      deps.log(`[gamepad] ${how}, restarting in ${wait} ms`);
      timer = setTimeout(launch, wait);
    });
    let greeted = false;
    let silent = 0;
    createInterface({ input: engine.stdout }).on('line', (line) => {
      if (done || current !== engine) return;
      silent = 0;
      const message = parseEngineLine(line);
      if (!message) return;
      if ('id' in message && message.id === HELLO) greeted = true;
      receive(message, send);
    });

    watchdog = setInterval(() => {
      silent++;
      if (!greeted && silent >= HANDSHAKE_TICKS) giveUp('loadkit-engine did not answer');
      // Its exit is then handled like any other crash.
      else if (greeted && silent === SILENT_TICKS) engine.kill('SIGKILL');
    }, TICK_MS);
    send(HELLO, 'v1.engine.hello', {});
  }

  function receive(message: EngineMessage, send: (id: number, method: string, params: object) => void): void {
    if ('id' in message) {
      const answer = waiting.get(message.id);
      if (answer) {
        if ('error' in message) deps.log(`[gamepad] loadkit-engine: ${message.error.message}`);
        return answer('result' in message ? message.result : null);
      }
      if (message.id >= FIRST_CALL) return; // Answered too late.
      if ('error' in message) return giveUp(`loadkit-engine: ${message.error.message}`);
      if (message.id === HELLO) {
        const { protocol, version } = message.result;
        if (protocol !== ENGINE_PROTOCOL) return giveUp(`loadkit-engine ${String(version)} speaks protocol ${String(protocol)}, not ${ENGINE_PROTOCOL}`);
        deps.log(`[gamepad] loadkit-engine ${String(version)} is reading the controllers`);
        // First, so no press gets past the gate.
        if (deps.session) send(SESSION, 'v1.session.start', deps.session.params());
        send(START, 'v1.input.start', { debug: deps.debug, ...(deps.steamSlotFile ? { steamSlotFile: deps.steamSlotFile } : {}) });
      }
      if (message.id === SESSION) {
        sessionUp = true;
        deps.session?.onUp((method, params = {}) => new Promise((resolve) => {
          const id = nextCall++;
          const timeout = setTimeout(() => answer(null), CALL_TIMEOUT_MS);
          const answer = (result: Record<string, unknown> | null) => {
            clearTimeout(timeout);
            waiting.delete(id);
            resolve(result);
          };
          waiting.set(id, answer);
          send(id, method, params);
        }));
      }
      return;
    }
    switch (message.event) {
      case 'v1.input.intent': {
        const { intent, repeat, sources, at } = message.params;
        if (repeat && now() - at > STALE_REPEAT_MS) return;
        // The engine's own counters follow at most a second later; "has any press arrived" can't wait for them.
        state = { ...state, intentsEmitted: state.intentsEmitted + 1, lastIntent: { intent, at: Date.now() } };
        return deps.onIntent(intent, sources);
      }
      case 'v1.input.devices': return setDevices(message.params.devices);
      case 'v1.input.state': state = message.params; return;
      case 'v1.input.held': return deps.session?.onHeld(message.params.intent, message.params.sources);
      case 'v1.session.gate': return deps.session?.onGate(message.params.held, message.params.via, message.params.why);
      case 'v1.session.steamInput': return deps.session?.onSteamInput(message.params);
      case 'v1.engine.log': return deps.log(message.params.message);
    }
  }

  function stop(): void {
    done = true;
    clearTimers();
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
