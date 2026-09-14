import { join } from 'node:path';

/** Loadkit's own state, under the `loadkit/<area>` userData convention already used by bench
 *  data and Minecraft pins. Never another application's directory. */
export function flagsPath(userData: string): string {
  return join(userData, 'loadkit', 'flags.json');
}

/** Read the beta opt-in. Never throws: a missing file (the normal first run), a corrupt file,
 *  a wrong-shaped value, or a reader that throws all mean OFF.
 *
 *  Only a literal `true` enables beta. A truthy string must not, or hand-editing the file turns
 *  features on by accident. */
export function loadBetaOptIn(readText: (p: string) => string | null, path: string): boolean {
  let raw: string | null;
  try {
    raw = readText(path);
  } catch {
    return false;
  }
  if (raw === null) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return false;
    return (parsed as { beta?: unknown }).beta === true;
  } catch {
    // Read once at boot, so this logs at most once per run.
    console.error('[loadkit] flags file unreadable, beta off');
    return false;
  }
}

/** Persist the opt-in. DELIBERATELY lets a write error propagate - the caller turns it into a
 *  visible failure in Settings. Do not wrap this in a try/catch here. */
export function saveBetaOptIn(
  writeText: (p: string, s: string) => void,
  path: string,
  on: boolean,
): void {
  writeText(path, JSON.stringify({ beta: on }, null, 2));
}
