// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { ChannelNotReachableError, connectChannel, createHelperClient, type HelperProcess } from './helper-client';

// A helper process made of three pipes: what the client writes comes out of `sent`, and
// `say` plays a line the real helper would have printed. Ending stdin makes it exit.
function fakeProc() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const exits = new EventEmitter();
  const sent: Record<string, unknown>[] = [];
  let buffered = '';
  stdin.on('data', (chunk: Buffer) => {
    buffered += chunk.toString();
    const lines = buffered.split('\n');
    buffered = lines.pop()!;
    for (const line of lines) sent.push(JSON.parse(line));
  });
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    stdout.end();
    exits.emit('exit');
  };
  stdin.on('end', exit);
  const proc: HelperProcess = {
    stdin,
    stdout,
    stderr,
    kill: () => (exit(), true),
    once: (event, listener) => exits.once(event, listener),
  };
  const say = (v: unknown) => stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v)}\n`);
  const nextRequest = async () => {
    while (sent.length === 0) await new Promise((r) => setTimeout(r, 1));
    return sent.shift()!;
  };
  return { proc, say, sent, nextRequest, stderr, stdout, exit };
}

it('matches a reply to its request by id, even when replies arrive out of order', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const first = h.request<{ n: number }>('focus.read');
  const second = h.request<{ n: number }>('proc.find', { pattern: 'x' });
  const a = await p.nextRequest();
  const b = await p.nextRequest();
  expect(a).toMatchObject({ op: 'focus.read' });
  expect(b).toMatchObject({ op: 'proc.find', pattern: 'x' });
  p.say({ id: b.id, ok: true, result: { n: 2 } });
  p.say({ id: a.id, ok: true, result: { n: 1 } });
  expect(await first).toEqual({ n: 1 });
  expect(await second).toEqual({ n: 2 });
  await h.close();
});

it('rejects with the helper error message when a request fails', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const pending = h.request('pad.plug', { model: 'x', tag: 't' });
  const sent = await p.nextRequest();
  p.say({ id: sent.id, ok: false, error: 'no such model' });
  await expect(pending).rejects.toThrow('no such model');
  await h.close();
});

it('helper request times out with the op name', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  await expect(h.request('focus.wait', {}, 20)).rejects.toThrow('helper timeout: focus.wait');
  // A reply that finally arrives for a request that already timed out is ignored.
  const late = await p.nextRequest();
  p.say({ id: late.id, ok: true, result: {} });
  await h.close();
});

it('keeps channel events in a log and streams events by kind', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const seen: unknown[] = [];
  const reading = (async () => {
    for await (const e of h.events('channel')) seen.push(e);
  })();
  await new Promise((r) => setTimeout(r, 5));
  const press = { t: 'press', at: 5, path: 'evdev', intent: 'down', fate: 'acted' };
  p.say({ ev: 'channel', event: { t: 'hello', at: 1, pid: 9, version: '0.1.57' } });
  p.say({ ev: 'capture', frame: 1 });
  p.say({ ev: 'channel', event: press });
  await h.close();
  await reading;
  expect(h.channelLog()).toEqual([{ t: 'hello', at: 1, pid: 9, version: '0.1.57' }, press]);
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual({ ev: 'channel', event: press });
});

it('fails every waiting request when the helper dies, and says what it printed to stderr', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const pending = h.request('focus.read');
  await p.nextRequest();
  p.stderr.write('Traceback: no uinput\n');
  await new Promise((r) => setTimeout(r, 5));
  p.exit();
  await expect(pending).rejects.toThrow(/helper exited.*no uinput/s);
  await expect(h.request('focus.read')).rejects.toThrow('helper exited');
});

it('close ends the helper by closing its stdin, which is what arms its watchdog', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  await h.close();
  expect(p.proc.stdin.writableEnded).toBe(true);
});

it('close kills a helper that does not exit after its stdin closes', async () => {
  const p = fakeProc();
  p.proc.stdin.removeAllListeners('end');
  const h = createHelperClient(p.proc, { exitWaitMs: 20 });
  await h.close();
  expect(p.stdout.writableEnded).toBe(true);
});

it('channel not reachable fails the run fast with that message', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const connecting = connectChannel(h, 1000);
  const sent = await p.nextRequest();
  expect(sent).toMatchObject({ op: 'channel.connect', timeoutMs: 1000 });
  p.say({ id: sent.id, ok: false, error: 'test channel not reachable' });
  await expect(connecting).rejects.toBeInstanceOf(ChannelNotReachableError);
  await expect(connecting).rejects.toThrow('test channel not reachable');
  await h.close();
});

it('passes other channel.connect failures through unchanged', async () => {
  const p = fakeProc();
  const h = createHelperClient(p.proc);
  const connecting = connectChannel(h, 1000);
  const sent = await p.nextRequest();
  p.say({ id: sent.id, ok: false, error: 'socket permission denied' });
  const error = await connecting.catch((e: unknown) => e);
  expect(error).not.toBeInstanceOf(ChannelNotReachableError);
  expect((error as Error).message).toBe('socket permission denied');
  await h.close();
});
