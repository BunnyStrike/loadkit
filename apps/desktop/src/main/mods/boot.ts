import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { z } from 'zod';

export const modBoot = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linux'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('windows'), id: z.string().regex(/^[1-9][0-9]{16,17}$/) }).strict(),
]);
export type ModBoot = z.infer<typeof modBoot>;

/** Read an OS boot stamp, never a boot time inferred from the adjustable wall clock. */
export async function readModBoot(
  platform: NodeJS.Platform = process.platform,
): Promise<ModBoot | undefined> {
  try {
    if (platform === 'linux') {
      return modBoot.parse({
        kind: 'linux',
        id: (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim(),
      });
    }
    if (platform === 'win32') {
      // LastBootUpTime is supplied by the OS. UTC file time avoids locale and DST formatting.
      const { stdout } = await promisify(execFile)(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToFileTimeUtc().ToString([System.Globalization.CultureInfo]::InvariantCulture)',
        ],
        { timeout: 5000, maxBuffer: 4096, windowsHide: true },
      );
      return modBoot.parse({ kind: 'windows', id: stdout.trim() });
    }
  } catch {
    // An unavailable boot stamp cannot justify clearing a launch marker.
  }
  return undefined;
}
