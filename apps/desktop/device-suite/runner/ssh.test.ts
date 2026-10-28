// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createSsh, execOk, shq, type SpawnFn } from './ssh';

// A spawn that records how ssh/scp were called and plays a scripted outcome.
function fakeSpawn(outcome: { stdout?: string; stderr?: string; code?: number; hang?: boolean }) {
  const calls: { command: string; args: string[]; options?: { detached?: boolean } }[] = [];
  const killed: string[] = [];
  // Children still in the terminal's foreground process group, which a Ctrl-C reaches.
  const foreground: EventEmitter[] = [];
  const spawn = ((command: string, args: string[], options?: { detached?: boolean }) => {
    calls.push({ command, args, options });
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: (s?: string) => boolean };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = (s) => (killed.push(s ?? 'SIGTERM'), child.emit('close', null), true);
    if (!options?.detached) foreground.push(child);
    if (!outcome.hang) {
      setImmediate(() => {
        child.stdout.end(outcome.stdout ?? '');
        child.stderr.end(outcome.stderr ?? '');
        setImmediate(() => child.emit('close', outcome.code ?? 0));
      });
    }
    return child;
  }) as unknown as SpawnFn;
  /** What the terminal does on Ctrl-C: every child in the foreground group gets SIGINT and dies. */
  const ctrlC = () => foreground.forEach((c) => c.emit('close', null));
  return { spawn, calls, killed, ctrlC };
}

it('quotes arguments for the device shell', () => {
  expect(shq('a b')).toBe("'a b'");
  expect(shq("it's")).toBe(`'it'\\''s'`);
});

it('runs every device command under the live session env, then the command', async () => {
  const f = fakeSpawn({ stdout: 'out\n', stderr: 'warn', code: 3 });
  const ssh = createSsh('steammachine-ts', f.spawn);
  const r = await ssh.exec('echo hi');
  expect(r).toEqual({ code: 3, stdout: 'out\n', stderr: 'warn' });
  expect(f.calls[0]!.command).toBe('ssh');
  const args = f.calls[0]!.args;
  expect(args).toContain('BatchMode=yes');
  const remote = args.at(-1)!;
  expect(args.at(-2)).toBe('steammachine-ts');
  expect(remote).toContain('/tmp/loadkit-device-suite/session-env.sh');
  expect(remote).toMatch(/eval "\$\(bash '.*session-env\.sh' 2>\/dev\/null\)"/);
  expect(remote.endsWith('; echo hi')).toBe(true);
});

it('gives up on a command that never finishes', async () => {
  const f = fakeSpawn({ hang: true });
  const ssh = createSsh('dev', f.spawn);
  await expect(ssh.exec('sleep 99', { timeoutMs: 20 })).rejects.toThrow('ssh timeout after 20ms: sleep 99');
  expect(f.killed).toEqual(['SIGKILL']);
});

it('copies with scp to alias:path and reports scp failures', async () => {
  const ok = fakeSpawn({});
  await createSsh('dev', ok.spawn).copy('/tmp/a b', '/home/deck/x');
  expect(ok.calls[0]!.command).toBe('scp');
  expect(ok.calls[0]!.args.slice(-2)).toEqual(['/tmp/a b', 'dev:/home/deck/x']);
  const bad = fakeSpawn({ stderr: 'No space left', code: 1 });
  await expect(createSsh('dev', bad.spawn).copy('/tmp/a', '/x')).rejects.toThrow('scp failed (1): No space left');
});

it('spawns a long-lived command with keepalives, so a dead link closes its stdin', () => {
  const f = fakeSpawn({ hang: true });
  createSsh('dev', f.spawn).spawn('python3 -I /tmp/x.py');
  const args = f.calls[0]!.args;
  expect(args).toContain('ServerAliveInterval=5');
  expect(args.at(-1)!.endsWith('; python3 -I /tmp/x.py')).toBe(true);
});

it('execOk throws with the command and its stderr when it fails', async () => {
  const f = fakeSpawn({ stderr: 'denied', code: 1 });
  await expect(execOk(createSsh('dev', f.spawn), 'rm /x')).rejects.toThrow('rm /x failed (1): denied');
});

it('a Ctrl-C at the terminal does not reach the helper, exec or scp children', async () => {
  const f = fakeSpawn({ hang: true });
  const ssh = createSsh('dev', f.spawn);
  const helper = ssh.spawn('python3 -I /tmp/x.py');
  const exited = vi.fn();
  helper.on('close', exited);
  const running = ssh.exec('sleep 5', { timeoutMs: 50 }).catch((e: Error) => e.message);
  const copying = ssh.copy('/tmp/a', '/x', { timeoutMs: 50 }).catch((e: Error) => e.message);
  expect(f.calls.every((c) => c.options?.detached === true)).toBe(true);
  f.ctrlC();
  expect(exited).not.toHaveBeenCalled();
  expect(await running).toContain('ssh timeout');
  expect(await copying).toContain('scp timeout');
});

it('scp has keepalives and gives up on a stalled copy', async () => {
  const f = fakeSpawn({ hang: true });
  const copying = createSsh('dev', f.spawn).copy('/tmp/AppImage', '/home/deck/x', { timeoutMs: 20 });
  expect(f.calls[0]!.args).toContain('ServerAliveInterval=5');
  expect(f.calls[0]!.args).toContain('ServerAliveCountMax=3');
  await expect(copying).rejects.toThrow('scp timeout after 20ms: /tmp/AppImage');
  expect(f.killed).toEqual(['SIGKILL']);
});
