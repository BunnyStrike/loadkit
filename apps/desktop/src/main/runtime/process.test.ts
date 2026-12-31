// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createProcessService } from './process';
function fixture() {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true), unref: vi.fn() });
  const spawn = vi.fn(() => child), events: unknown[] = [];
  const launched: boolean[] = [];
  const service = createProcessService({ spawn, diagnostic: event => events.push(event), onLaunchedChanged: () => launched.push(service.anyLaunched()) });
  const plan = { command: '/game', args: ['secret'], cwd: '/games', env: { TOKEN: 'secret' } };
  return { child, spawn, events, launched, service, plan };
}
it('holds use lease before planning and until exit, not just spawn', async () => {
  const f = fixture();
  const launching = f.service.launch('id', async () => {
    await expect(f.service.withMutation('id', async () => {})).rejects.toThrow('in use');
    return f.plan;
  });
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
  f.child.emit('spawn'); const running = await launching;
  expect(f.service.isLaunched('id')).toBe(true);
  expect(f.service.anyLaunched()).toBe(true);
  await expect(f.service.withMutation('id', async () => {})).rejects.toThrow('in use');
  f.child.emit('exit', 0); await running.exited;
  expect(f.service.isLaunched('id')).toBe(false);
  expect(f.service.anyLaunched()).toBe(false);
  expect(f.launched).toEqual([true, false]);
  await expect(f.service.withMutation('id', async () => { expect(f.service.isLaunched('id')).toBe(false); return 42; })).resolves.toBe(42);
  expect(JSON.stringify(f.events)).not.toContain('secret');
});
it('cancellation waits for child exit and never exposes raw process failures', async () => {
  const f = fixture(), controller = new AbortController();
  const launching = f.service.launch('id', async () => f.plan, controller.signal);
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
  f.child.emit('spawn'); const running = await launching;
  controller.abort(); expect(f.child.kill).toHaveBeenCalled();
  await expect(f.service.withMutation('id', async () => {})).rejects.toThrow();
  let exited = false; void running.exited.then(() => { exited = true; });
  await Promise.resolve(); expect(exited).toBe(false);
  f.child.emit('error', new Error('token secret'));
  await expect(f.service.withMutation('id', async () => {})).rejects.toThrow();
  f.child.emit('exit', null); await running.exited;
  await f.service.withMutation('id', async () => {});
  expect(JSON.stringify(f.events)).not.toContain('secret');
});
it('revalidates after asynchronous authorization and calls its final guard immediately before spawn', async () => {
  const f = fixture(); let authorized = true, plans = 0;
  const plan = async () => { plans++; if (plans === 2) authorized = false; return f.plan; };
  await expect(f.service.launch('id', plan, undefined, async () => () => { if (!authorized) throw new Error('secret token changed'); })).rejects.toThrow('could not start');
  expect(plans).toBe(2); expect(f.spawn).not.toHaveBeenCalled();
  await f.service.withMutation('id', async () => {});
});

it.each(['exit-first', 'persistence-first'] as const)('settles failed PID persistence with %s and holds lease through cleanup', async order => {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
  let failStarted!: (error: Error) => void, finishRelease!: () => void;
  const persistence = new Promise<void>((_resolve, reject) => { failStarted = reject; });
  const cleanup = new Promise<void>(resolve => { finishRelease = resolve; });
  const release = vi.fn(() => cleanup), started = vi.fn(() => persistence);
  const spawn = vi.fn(() => child);
  const service = createProcessService({ spawn, lifetime: { acquire: async () => ({ started, release }) } });
  let outcome = 'pending';
  const launching = service.launch('id', async () => ({ command: '/game', args: [], cwd: '/games' }));
  const settled = launching.then(() => { outcome = 'fulfilled'; }, error => { outcome = error.message; });
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled()); child.emit('spawn');
  if (order === 'exit-first') child.emit('exit', 0);
  else { failStarted(new Error('private filesystem path')); await vi.waitFor(() => expect(child.kill).toHaveBeenCalled()); }
  await expect(service.withMutation('id', async () => {})).rejects.toThrow('in use');
  expect(release).not.toHaveBeenCalled(); expect(outcome).toBe('pending');
  if (order === 'exit-first') failStarted(new Error('private filesystem path'));
  else child.emit('exit', 0);
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  await expect(service.withMutation('id', async () => {})).rejects.toThrow('in use');
  expect(outcome).toBe('pending'); finishRelease();
  await vi.waitFor(() => expect(outcome).toBe('The game could not start.'));
  await settled;
  await service.withMutation('id', async () => {});
});
