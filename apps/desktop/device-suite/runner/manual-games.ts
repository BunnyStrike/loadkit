// Registers and removes the probe game in Loadkit's manual-games.json on the device, by id only.
// Loadkit stores the list as plain compact JSON (src/main/manual-games-store.ts) and treats a
// missing file as an empty list, so this does the same. Only call while Loadkit is not running.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ManualGame } from '../../src/shared/types';
import { DEVICE } from './context';
import { execOk, shq, type Ssh } from './ssh';

export const PROBE_GAME_ID = 'loadkit-device-suite-probe';
/** The probe game appends here; the helper's `probe.log` op reads it. */
export const PROBE_LOG = `${DEVICE.helperDir}/probe.log`;

/** A game that is only a window and a button logger, so scenarios can see what a launched game receives. */
export function probeGame(): ManualGame {
  return {
    id: PROBE_GAME_ID,
    name: 'Loadkit probe game',
    exec: 'python3',
    args: ['-I', `${DEVICE.helperDir}/probe_game.py`, '--log', PROBE_LOG],
  };
}

/** Empties the probe log (creating it): the lines an earlier boot left have `at` values from another monotonic epoch. */
export async function resetProbeLog(ssh: Ssh): Promise<void> {
  await execOk(ssh, `mkdir -p ${shq(DEVICE.helperDir)} && : > ${shq(PROBE_LOG)}`);
}

/** null when the file does not exist. A file that is not a JSON list is an error, never overwritten. */
async function read(ssh: Ssh, file: string): Promise<ManualGame[] | null> {
  if ((await ssh.exec(`test -e ${shq(file)}`)).code !== 0) return null;
  const text = await execOk(ssh, `cat ${shq(file)}`);
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed as ManualGame[];
  } catch {
    // reported below, with the file name
  }
  throw new Error(`${file} is not a JSON list, so it was left as it is`);
}

/**
 * The file is James's real list, so it is replaced atomically (a temp file beside it, then `mv`) and
 * backed up once, before the first change, to `<file>.device-suite-backup` (never overwritten).
 */
async function write(ssh: Ssh, file: string, games: ManualGame[], existed: boolean): Promise<void> {
  const backup = `${file}.device-suite-backup`;
  if (existed && (await ssh.exec(`test -e ${shq(backup)}`)).code !== 0) {
    await execOk(ssh, `cp -p ${shq(file)} ${shq(backup)}`);
  }
  const local = mkdtempSync(join(tmpdir(), 'device-suite-games-'));
  try {
    const path = join(local, 'manual-games.json');
    writeFileSync(path, JSON.stringify(games));
    await execOk(ssh, `mkdir -p ${shq(dirname(file))}`);
    const temp = `${file}.device-suite-tmp`;
    await ssh.copy(path, temp);
    await execOk(ssh, `mv -f ${shq(temp)} ${shq(file)}`);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
}

/** Adds the game, replacing an entry with the same id, so adding twice leaves one. */
export async function addManualGame(ssh: Ssh, file: string, game: ManualGame): Promise<void> {
  const games = await read(ssh, file);
  await write(ssh, file, [...(games ?? []).filter((g) => g.id !== game.id), game], games !== null);
}

/** Removes the entry with this id. A file that never existed stays absent, one with no such entry is not touched, and one emptied stays as `[]`. */
export async function removeManualGame(ssh: Ssh, file: string, id: string): Promise<void> {
  const games = await read(ssh, file);
  if (games === null || !games.some((g) => g.id === id)) return;
  await write(ssh, file, games.filter((g) => g.id !== id), true);
}
