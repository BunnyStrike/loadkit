// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createSsh, execOk, shq, type SpawnFn } from './ssh';

// A spawn that records how ssh/scp were called and plays a scripted outcome.
function fakeSpawn(outcome: { stdout?: string; stderr?: string; code?: number; hang?: boolean }) {
  const calls: { command: string; args: string[] }[] = [];
  const killed: string[] = [];
  const spawn = ((command: string, args: string[]) => {
    calls.push({ command, args });
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: (s?: string) => boolean };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = (s) => (killed.push(s ?? 'SIGTERM'), child.emit('close', null), true);
    if (!outcome.hang) {
      setImmediate(() => {
        child.stdout.end(outcome.stdout ?? '');
        child.stderr.end(outcome.stderr ?? '');
        setImmediate(() => child.emit('close', outcome.code ?? 0));
      });
    }
    return child;
  }) as unknown as SpawnFn;
  return { spawn, calls, killed };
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
