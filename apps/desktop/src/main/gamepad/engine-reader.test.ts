// @vitest-environment node
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEngineLine } from './engine-protocol';
import { CALL_TIMEOUT_MS, createEngineReader, HANDSHAKE_TICKS, HEALTHY_MS, RESTART_AFTER_MS, SILENT_TICKS, STALE_REPEAT_MS, TICK_MS, type EngineCall, type EngineProcess, type EngineSession } from './engine-reader';

const protocolLines = readFileSync(new URL('../../../../../crates/engine/tests/protocol-v1.jsonl', import.meta.url), 'utf8').trim().split('\n');
const [hello, , devices, intent, state, , held, gate, pinned] = protocolLines as [string, string, string, string, string, string, string, string, string];

describe('parseEngineLine', () => {
  it('reads every message the engine sends', () => {
    expect(protocolLines).toHaveLength(10);
    for (const line of protocolLines) expect(parseEngineLine(line), line).toEqual(JSON.parse(line));
  });

  it('passes over what it does not know', () => {
    for (const line of ['', 'not json', '{"event":"v2.new","params":{}}', '{"event":"v1.input.intent","params":{"intent":"selfDestruct","sources":[],"at":1}}']) {
      expect(parseEngineLine(line)).toBeNull();
    }
  });
});

class FakeEngine extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn();
  sent: { id: number; method: string; params: unknown }[] = [];
  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split('\n')) this.sent.push(JSON.parse(line));
    });
  }
  async say(...lines: string[]) {
    this.stdout.write(`${lines.join('\n')}\n`);
    await vi.advanceTimersByTimeAsync(0);
  }
}

function setup(session?: EngineSession) {
  const engines: FakeEngine[] = [];
  const deps = {
    start: vi.fn((): EngineProcess => { const e = new FakeEngine(); engines.push(e); return e as unknown as EngineProcess; }),
    steamSlotFile: '/tmp/slots',
    debug: false,
    log: vi.fn(),
    onIntent: vi.fn(),
    onDevicesChanged: vi.fn(),
    onGiveUp: vi.fn(),
    now: vi.fn(() => 123456),
    ...(session ? { session } : {}),
  };
  const reader = createEngineReader(deps);
  return { reader, deps, engines };
}

describe('createEngineReader', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shakes hands, starts input with Steam\'s slot file, and hands on pads, presses and counters', async () => {
    const { reader, deps, engines } = setup();
    const engine = engines[0]!;
    await engine.say(hello);
    expect(engine.sent).toEqual([
      { id: 1, method: 'v1.engine.hello', params: {} },
      { id: 2, method: 'v1.input.start', params: { steamSlotFile: '/tmp/slots', debug: false } },
    ]);
    expect(reader.steamPadOpen()).toBe(false);
    await engine.say(devices, intent);
    expect(reader.steamPadOpen()).toBe(true);
    expect(deps.onDevicesChanged).toHaveBeenCalledWith(JSON.parse(devices).params.devices);
    expect(deps.onIntent.mock.calls).toEqual([['altAction', ['/dev/input/event20']]]);
    // Counted at once: the "no controller" hint must not wait for the next counters.
    expect(reader.getState()).toMatchObject({ intentsEmitted: 1, lastIntent: { intent: 'altAction' } });
    await engine.say(state);
    expect(reader.getState()).toMatchObject({ eventsRead: 42, intentsEmitted: 3, devices: [{ path: '/dev/input/event20' }, { path: '/dev/input/event9' }] });
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TICKS * TICK_MS * 2);
    expect(deps.onGiveUp).not.toHaveBeenCalled();
  });

  it('restarts a crashed engine, reports its pads gone, and gives up when it keeps crashing', async () => {
    const { deps, engines } = setup();
    await engines[0]!.say(hello, devices);
    for (const [i, wait] of RESTART_AFTER_MS.entries()) {
      engines[i]!.emit('exit', null, 'SIGSEGV');
      expect(deps.onDevicesChanged).toHaveBeenLastCalledWith([]);
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(engines).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(engines).toHaveLength(i + 2);
    }
    expect(deps.onGiveUp).not.toHaveBeenCalled();
    engines.at(-1)!.emit('exit', 1, null);
    expect(deps.onGiveUp).toHaveBeenCalledOnce();
  });

  it('kills an engine that has gone silent, and starts another', async () => {
    const { deps, engines } = setup();
    await engines[0]!.say(hello, devices);
    await vi.advanceTimersByTimeAsync(SILENT_TICKS * TICK_MS - 1);
    expect(engines[0]!.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(engines[0]!.kill).toHaveBeenCalledWith('SIGKILL');
    engines[0]!.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(RESTART_AFTER_MS[0]!);
    expect(engines).toHaveLength(2);
    expect(deps.onGiveUp).not.toHaveBeenCalled();
  });

  it('drops repeats that queued up while the app was busy, but no presses', async () => {
    const { deps, engines } = setup();
    const at = (JSON.parse(intent) as { params: { at: number } }).params.at;
    const repeat = intent.replace('"repeat":false', '"repeat":true');
    await engines[0]!.say(hello);
    deps.now.mockReturnValue(at + STALE_REPEAT_MS);
    await engines[0]!.say(repeat);
    expect(deps.onIntent).toHaveBeenCalledTimes(1);
    deps.now.mockReturnValue(at + STALE_REPEAT_MS + 1);
    await engines[0]!.say(repeat);
    expect(deps.onIntent).toHaveBeenCalledTimes(1);
    await engines[0]!.say(intent);
    expect(deps.onIntent).toHaveBeenCalledTimes(2);
  });

  it('forgets old crashes once it has run for a while', async () => {
    const { deps, engines } = setup();
    for (let i = 0; i < 10; i++) {
      await engines[i]!.say(hello);
      for (let t = 0; t < HEALTHY_MS; t += 3000) {
        await engines[i]!.say(state);
        await vi.advanceTimersByTimeAsync(3000);
      }
      engines[i]!.emit('exit', 1, null);
      await vi.advanceTimersByTimeAsync(RESTART_AFTER_MS[0]!);
    }
    expect(deps.onGiveUp).not.toHaveBeenCalled();
  });

  it.each<[string, (e: FakeEngine) => unknown]>([
    ['cannot be started', (e) => e.emit('error', new Error('ENOENT'))],
    ['never answers', () => vi.advanceTimersByTimeAsync(HANDSHAKE_TICKS * TICK_MS)],
    ['speaks another protocol', (e) => e.say('{"id":1,"result":{"protocol":2,"version":"9.0.0"}}')],
    ['refuses to start input', (e) => e.say(hello, '{"id":2,"error":{"code":"failed","message":"no threads"}}')],
  ])('gives up at once when the engine %s', async (_what, fail) => {
    const { deps, engines } = setup();
    await fail(engines[0]!);
    expect(deps.onGiveUp).toHaveBeenCalledOnce();
    engines[0]!.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.onGiveUp).toHaveBeenCalledOnce();
    expect(engines).toHaveLength(1);
  });

  it('stop closes stdin, which ends the engine, and does not restart it', async () => {
    const { reader, deps, engines } = setup();
    await engines[0]!.say(hello);
    reader.stop();
    expect(engines[0]!.stdin.writableEnded).toBe(true);
    engines[0]!.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(engines).toHaveLength(1);
    expect(deps.onGiveUp).not.toHaveBeenCalled();
  });
});

describe('createEngineReader with a session', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const started = '{"id":3,"result":{}}';
  function withSession() {
    let call!: EngineCall;
    const session = {
      params: vi.fn(() => ({ appId: 5 })), onUp: vi.fn((c: EngineCall) => { call = c; }), onDown: vi.fn(),
      onHeld: vi.fn(), onGate: vi.fn(), onSteamInput: vi.fn(),
    };
    return { session, call: (...args: Parameters<EngineCall>) => call(...args), ...setup(session) };
  }

  it('starts the session before input, so no press gets past the gate, and hands on what it reports', async () => {
    const { session, engines } = withSession();
    await engines[0]!.say(hello);
    expect(engines[0]!.sent.slice(1)).toMatchObject([{ id: 3, method: 'v1.session.start', params: { appId: 5 } }, { id: 2, method: 'v1.input.start' }]);
    expect(session.onUp).not.toHaveBeenCalled();
    await engines[0]!.say(started, held, gate, pinned);
    expect(session.onUp).toHaveBeenCalledOnce();
    expect(session.onHeld).toHaveBeenCalledWith('down', ['/dev/input/event20']);
    expect(session.onGate).toHaveBeenCalledWith(true, 'gamescope', 'steamUi');
    expect(session.onSteamInput).toHaveBeenCalledWith(JSON.parse(pinned).params);
  });

  it('answers calls, and answers null when the engine refuses, is slow or dies', async () => {
    const { session, call, deps, engines } = withSession();
    await engines[0]!.say(hello, started);
    const lastId = () => engines[0]!.sent.at(-1)!.id;
    const answered = call('v1.session.held');
    await vi.advanceTimersByTimeAsync(0);
    expect(engines[0]!.sent.at(-1)).toMatchObject({ method: 'v1.session.held', params: {} });
    await engines[0]!.say(`{"id":${lastId()},"result":{"held":true}}`);
    expect(await answered).toEqual({ held: true });

    const refused = call('v1.nope');
    await vi.advanceTimersByTimeAsync(0);
    await engines[0]!.say(`{"id":${lastId()},"error":{"code":"unknown_method","message":"no"}}`);
    expect(await refused).toBeNull();

    const slow = call('v1.session.held');
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
    expect(await slow).toBeNull();
    await engines[0]!.say(`{"id":${lastId()},"error":{"code":"failed","message":"late"}}`);
    expect(deps.onGiveUp).not.toHaveBeenCalled();

    const cut = call('v1.session.held');
    engines[0]!.emit('exit', 1, null);
    expect(await cut).toBeNull();
    expect(session.onDown).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(RESTART_AFTER_MS[0]!);
    await engines[1]!.say(hello, started);
    expect(session.onUp).toHaveBeenCalledTimes(2);
  });

  it('gives up when the session cannot start', async () => {
    const { session, deps, engines } = withSession();
    await engines[0]!.say(hello, '{"id":3,"error":{"code":"failed","message":"no threads"}}');
    expect(deps.onGiveUp).toHaveBeenCalledOnce();
    expect(session.onDown).not.toHaveBeenCalled();
  });

  it('tells an engine it gives up on to leave the pin alone, but not one that ends with the app', async () => {
    const quit = withSession();
    await quit.engines[0]!.say(hello, started);
    quit.reader.stop();
    expect(quit.engines[0]!.sent.map((m) => m.method)).not.toContain('v1.session.stop');
    expect(quit.session.onDown).not.toHaveBeenCalled();

    const { session, deps, engines } = withSession();
    await engines[0]!.say(hello, started);
    engines[0]!.emit('error', new Error('broken'));
    await vi.advanceTimersByTimeAsync(0);
    expect(engines[0]!.sent.at(-1)!.method).toBe('v1.session.stop');
    expect(session.onDown.mock.invocationCallOrder[0]).toBeLessThan(deps.onGiveUp.mock.invocationCallOrder[0]!);
  });
});
