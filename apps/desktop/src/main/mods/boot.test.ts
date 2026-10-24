// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { readModBoot } from './boot';
const io = vi.hoisted(() => ({ read: vi.fn(), execute: vi.fn() }));
vi.mock('node:fs/promises', () => ({ readFile: io.read }));
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: io.execute }) };
});
beforeEach(() => {
  io.read.mockReset();
  io.execute.mockReset();
});
it('reads the Linux kernel boot UUID', async () => {
  const id = '23f4f52e-fb0f-4c35-92a2-e37f6dbdcb3f';
  io.read.mockResolvedValue(id + '\n');
  expect(await readModBoot('linux')).toEqual({ kind: 'linux', id });
  expect(io.read).toHaveBeenCalledWith('/proc/sys/kernel/random/boot_id', 'utf8');
  expect(io.execute).not.toHaveBeenCalled();
});
it('reads Windows OS boot time through a bounded, noninteractive query', async () => {
  io.execute.mockResolvedValue({ stdout: '133456789012345678\r\n' });
  expect(await readModBoot('win32')).toEqual({ kind: 'windows', id: '133456789012345678' });
  expect(io.execute).toHaveBeenCalledWith(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      expect.stringMatching(/Win32_OperatingSystem -ErrorAction Stop.*LastBootUpTime.ToFileTimeUtc/),
    ],
    { timeout: 5000, maxBuffer: 4096, windowsHide: true },
  );
});
it.each(['', 'not-a-boot', '0', '133456789012345678\n133456789012345679'])(
  'refuses malformed boot evidence %j',
  async (output) => {
    io.read.mockResolvedValue(output);
    io.execute.mockResolvedValue({ stdout: output });
    expect(await readModBoot('linux')).toBeUndefined();
    expect(await readModBoot('win32')).toBeUndefined();
  },
);
it('keeps query failures and unsupported platforms unavailable', async () => {
  io.read.mockRejectedValue(new Error('access denied'));
  io.execute.mockRejectedValue(new Error('timed out'));
  expect(await readModBoot('linux')).toBeUndefined();
  expect(await readModBoot('win32')).toBeUndefined();
  io.read.mockClear();
  io.execute.mockClear();
  expect(await readModBoot('darwin')).toBeUndefined();
  expect(io.read).not.toHaveBeenCalled();
  expect(io.execute).not.toHaveBeenCalled();
});
