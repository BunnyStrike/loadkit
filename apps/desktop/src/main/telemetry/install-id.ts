import { join } from 'node:path';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Under `loadkit/`, beside flags.json. NOT device-id.json: that is the operator diagnostics id,
 *  and a user must be able to reset one without touching the other. */
export function installIdPath(userData: string): string {
  return join(userData, 'loadkit', 'telemetry-id');
}

/** A random UUID, minted once. `minted` tells the caller this is the install's first run, which is
 *  what makes the first heartbeat's cleanExit null instead of a guess. */
export function resolveInstallId(d: { read(): string | null; write(id: string): void; generate(): string }): { id: string; minted: boolean } {
  let stored: string | null = null;
  try {
    stored = d.read()?.trim() ?? null;
  } catch {
    stored = null;
  }
  if (stored && UUID_RE.test(stored)) return { id: stored, minted: false };
  const id = d.generate();
  d.write(id);
  return { id, minted: true };
}

export function resetInstallId(d: { write(id: string): void; generate(): string }): string {
  const id = d.generate();
  d.write(id);
  return id;
}
