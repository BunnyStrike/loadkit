// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createProcessService } from './process';
function fixture() {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true), unref: vi.fn() });
  const spawn = vi.fn(() => child), events: unknown[] = [];
  const service = createProcessService({ spawn, diagnostic: event => events.push(event) });
  const plan = { command: '/game', args: ['secret'], cwd: '/games', env: { TOKEN: 'secret' } };
  return { child, spawn, events, service, plan };
}
it('holds use lease before planning and until exit, not just spawn', async () => {
  const f = fixture();
  const launching = f.service.launch('id', async () => {
    await expect(f.service.withMutation('id', async () => {})).rejects.toThrow('in use');
    return f.plan;
  });
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
  f.child.emit('spawn'); const running = await launching;
  await expect(f.service.withMutation('id', async () => {})).rejects.toThrow('in use');
  f.child.emit('exit', 0); await running.exited;
  await expect(f.service.withMutation('id', async () => 42)).resolves.toBe(42);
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
