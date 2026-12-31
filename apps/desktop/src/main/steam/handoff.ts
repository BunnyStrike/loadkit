// Who does the Steam handoff: loadkit-engine (crates/engine/src/session), or the code in this process
// (createSteamInputArbiter in force-input.ts and createGameGate in gamepad/game-gate.ts).
//
// The engine is off until it has passed on a Steam Machine (LOAD-166). It needs the engine's controller input
// (gamepad/controller-input.ts) plus an empty file called `engine-handoff` in LoadKit's data folder, or
// LOADKIT_ENGINE_HANDOFF=1 for one run (0 forces it off). While the engine is starting, restarting or given up on, the
// code in this process does the job, so exactly one of the two holds Steam Input's pin at any time.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineCall, EngineSession } from '../gamepad/engine-reader';
import type { EngineSteamInput } from '../gamepad/engine-protocol';
import type { GateReason } from '../gamepad/game-gate';
import type { createSteamInputArbiter } from './force-input';

export const ENGINE_HANDOFF_FLAG = 'engine-handoff';

export function engineHandoffWanted(d: { engineInput: boolean; env: Record<string, string | undefined>; userData: string }): boolean {
  if (!d.engineInput) return false;
  const forced = d.env['LOADKIT_ENGINE_HANDOFF'];
  if (forced === '1' || forced === '0') return forced === '1';
  return existsSync(join(d.userData, ENGINE_HANDOFF_FLAG));
}

export interface SteamHandoffDeps {
  arbiter: ReturnType<typeof createSteamInputArbiter>;
  /** LoadKit's own Steam app id, or null when Steam didn't start it and there is nothing to pin. */
  appId: string | null;
  pid: number;
  displays: readonly string[];
  windowFocused(): boolean;
  /** The engine told Steam whose controls to use, or could not. */
  onSteamInput(told: EngineSteamInput): void;
  onGate(held: boolean, via: 'gamescope' | 'focus' | 'failed', why: GateReason): void;
}

/** This process's own way to do it, once it exists. */
export interface BuiltInHandoff {
  gate: { suspended(): Promise<boolean> };
  /** Starts following gamescope's focus for the arbiter, and returns what stops it. */
  watchFocus(): () => void;
  runnerRunning(): boolean;
}

export function createSteamHandoff(deps: SteamHandoffDeps) {
  let builtIn: BuiltInHandoff | null = null;
  let stopWatch: (() => void) | null = null;
  /** Set while the engine does the handoff. */
  let engine: EngineCall | null = null;
  let enginePinned = false;
  let exiting = false;
  /** When LoadKit last started a Steam game, for whoever takes over before that game shows up. */
  let launchedAt = -Infinity;

  const watch = () => {
    if (deps.appId !== null && !engine && !exiting) stopWatch ??= builtIn?.watchFocus() ?? null;
  };
  const unwatch = () => {
    stopWatch?.();
    stopWatch = null;
  };
  /** LoadKit wants the controller: its window has the focus. It gets it unless a game is running. */
  const claim = () => {
    if (deps.appId === null) return;
    if (engine) void engine('v1.session.claim');
    else void deps.arbiter.focused();
  };

  const session = (onHeld: EngineSession['onHeld']): EngineSession => ({
    params: () => ({
      appId: deps.appId === null ? null : Number(deps.appId),
      loadkitPid: deps.pid,
      displays: deps.displays,
      windowFocused: deps.windowFocused(),
      runnerRunning: builtIn?.runnerRunning() ?? false,
    }),
    onUp: (call) => {
      if (exiting) return;
      enginePinned = deps.arbiter.holding();
      engine = call;
      unwatch();
      deps.arbiter.adopt(false);
      // As it is now: this process was still in charge until here.
      void call('v1.session.adopt', { pinned: enginePinned, launchedMsAgo: Number.isFinite(launchedAt) ? Math.max(0, Date.now() - launchedAt) : null });
      // Either may have changed since the session's start was written.
      void call('v1.session.window', { focused: deps.windowFocused() });
      void call('v1.session.runner', { running: builtIn?.runnerRunning() ?? false });
      if (deps.windowFocused()) claim();
    },
    onDown: () => {
      if (!engine) return;
      engine = null;
      if (exiting) return;
      deps.arbiter.adopt(enginePinned, launchedAt);
      watch();
      if (deps.windowFocused()) claim();
    },
    onHeld,
    onGate: deps.onGate,
    onSteamInput: (told) => {
      enginePinned = told.appId !== null;
      deps.onSteamInput(told);
    },
  });

  return {
    session,
    ready(own: BuiltInHandoff): void {
      builtIn = own;
      watch();
    },
    claim,
    /** Await it before starting a Steam game, which must find the controller free. */
    async gameLaunching(): Promise<void> {
      launchedAt = Date.now();
      if (engine && (await engine('v1.session.launch')) !== null) return;
      // It did not answer in time, so let go from here. Doing it twice is harmless.
      if (engine) deps.arbiter.adopt(enginePinned);
      deps.arbiter.gameLaunching();
    },
    /** The launch never went out: take the controller back. */
    launchFailed(): void {
      launchedAt = -Infinity;
      if (deps.appId === null) return;
      if (engine) void engine('v1.session.launchFailed');
      else void deps.arbiter.launchFailed();
    },
    windowFocusChanged(): void {
      void engine?.('v1.session.window', { focused: deps.windowFocused() });
    },
    runnerChanged(): void {
      void engine?.('v1.session.runner', { running: builtIn?.runnerRunning() ?? false });
    },
    /** LoadKit is quitting: never pin again. The engine also releases; the caller's own release follows and is harmless. */
    exiting(): void {
      exiting = true;
      deps.arbiter.exiting();
      void engine?.('v1.session.quit');
      unwatch();
    },
    /** For presses that did not come through the engine: do they belong to what is in front of LoadKit? */
    async suspended(): Promise<boolean> {
      const held = engine && (await engine('v1.session.held'))?.['held'];
      if (typeof held === 'boolean') return held;
      return builtIn ? builtIn.gate.suspended() : false;
    },
    /** The gate for the reader's own presses. The engine has already held back what is not LoadKit's. */
    readerGate: {
      suspended: (): Promise<boolean> => (engine || !builtIn ? Promise.resolve(false) : builtIn.gate.suspended()),
    },
  };
}
