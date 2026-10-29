// The suite's flag files are boot-scoped. The runner (and the device helper) write the kernel's current boot id into
// `<userData>/test-channel` and `<userData>/test-channel-no-launch`; Loadkit honours a file only while its content is
// that id. A device that lost power or crashed mid-run keeps the files in ~/.config, but the id is new after the reboot,
// so the normal Loadkit James starts next sees no channel (updater on) and no lock (launches work).
import { readFileSync } from 'node:fs';

export const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';

type ReadText = (path: string) => string;
const readUtf8: ReadText = (path) => readFileSync(path, 'utf8');

/** This boot's id, trimmed, or null when it cannot be read (a platform without it): nothing then matches. */
export function currentBootId(read: ReadText = readUtf8): string | null {
  try {
    return read(BOOT_ID_FILE).trim() || null;
  } catch {
    return null;
  }
}

let cached: string | null | undefined;
/** The boot id does not change while Loadkit runs, so it is read once, and only when a flag file exists. */
export const bootIdOnce = (): string | null => (cached === undefined ? (cached = currentBootId()) : cached);

export type FlagState = 'absent' | 'current' | 'stale';

/**
 * `absent`: no file. `current`: it holds this boot's id. `stale`: anything else, including an empty file, one that cannot
 * be read, and a boot id that cannot be known: a flag nobody can vouch for is not honoured. Asking about an absent file
 * costs the one failed read and never touches the boot id.
 */
export function flagState(path: string, deps: { bootId?: () => string | null; readFile?: ReadText } = {}): FlagState {
  let content: string;
  try {
    content = (deps.readFile ?? readUtf8)(path);
  } catch (e) {
    return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'absent' : 'stale';
  }
  const boot = (deps.bootId ?? bootIdOnce)();
  return boot !== null && content.trim() === boot ? 'current' : 'stale';
}
