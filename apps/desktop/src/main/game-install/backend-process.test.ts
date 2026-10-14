import { describe, expect, it } from 'vitest';
import { runBackendCommand } from './backend-process';

const sh = (script: string) => ({ executable: '/bin/sh', args: ['-c', script], env: { PATH: '/usr/bin:/bin' },
  signal: new AbortController().signal, timeoutMs: 10_000, capture: true });

describe.skipIf(process.platform === 'win32')('runBackendCommand', () => {
  it('captures stdout and delivers stderr lines', async () => {
    const lines: string[] = [];
    await expect(runBackendCommand({ ...sh('echo out; echo one >&2; printf two >&2; echo >&2'), line: l => lines.push(l) })).resolves.toBe('out\n');
    expect(lines).toEqual(['one', 'two']);
  });
  it('drops oversized stderr lines without delivering them', async () => {
    const lines: string[] = [];
    await runBackendCommand({ ...sh('head -c 5000 /dev/zero | tr "\\0" a >&2; echo >&2; echo ok >&2'), line: l => lines.push(l) });
    expect(lines).toEqual(['ok']);
  });
  it('reports non-zero exit as failed', async () => {
    await expect(runBackendCommand(sh('exit 3'))).rejects.toMatchObject({ code: 'failed' });
  });
  it('cancels the whole process group', async () => {
    const stop = new AbortController();
    const running = runBackendCommand({ ...sh('sleep 30 & wait'), signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await expect(running).rejects.toMatchObject({ code: 'cancelled' });
  });
});
