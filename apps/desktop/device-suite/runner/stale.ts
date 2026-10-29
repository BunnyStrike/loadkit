// What an earlier run can leave behind when it never got to clean up (a power cut, a crash of the runner and its helper):
// flag files, the probe game's entry in manual-games.json, the Loadkit tile's link on a suite build. Preflight clears it before
// a new run, and says so, because James's own Loadkit would otherwise start next to it: the flag files are boot-scoped so Loadkit
// ignores a stale one, but the link would still launch an old suite build from Steam's tile.
//
// Only called when no run is active (preflight has already found the run lock absent).
import { posix } from 'node:path';
import { DEVICE } from './context';
import { isSuiteAppImage } from './cleanup';
import { PROBE_GAME_ID, removeManualGame } from './manual-games';
import { shq, type Ssh } from './ssh';

export type StaleResult = { ok: true; notes: string[] } | { ok: false; reason: string };

const exists = async (ssh: Ssh, path: string) => (await ssh.exec(`test -e ${shq(path)}`)).code === 0;
const isFile = async (ssh: Ssh, path: string) => (await ssh.exec(`test -f ${shq(path)}`)).code === 0;

/** A place the link may go back to: a real file directly under ~/Applications that is not a suite build. */
async function usableTarget(ssh: Ssh, target: string): Promise<boolean> {
  return (
    target !== '' &&
    posix.normalize(target) === target &&
    posix.dirname(target) === DEVICE.applicationsDir &&
    !posix.basename(target).includes('-suite-') &&
    (await isFile(ssh, target))
  );
}

export async function clearStaleState(ssh: Ssh): Promise<StaleResult> {
  const notes: string[] = [];

  for (const [name, path] of [['test-channel', DEVICE.flagFile], ['test-channel-no-launch', DEVICE.noLaunchFile]] as const) {
    if (await exists(ssh, path)) {
      await ssh.exec(`rm -f ${shq(path)}`);
      notes.push(`removed a ${name} flag file an earlier run left in Loadkit's folder`);
    }
  }

  if (await removeManualGame(ssh, DEVICE.manualGamesFile, PROBE_GAME_ID)) {
    notes.push("removed the probe game an earlier run left in Loadkit's manual games");
  }

  const link = await ssh.exec(`readlink ${shq(DEVICE.appLink)}`);
  const linked = link.code === 0 ? link.stdout.trim() : '';
  if (linked !== '' && posix.basename(linked).includes('-suite-')) {
    const record = await ssh.exec(`cat ${shq(DEVICE.linkRecord)}`);
    const recorded = record.code === 0 ? record.stdout.trim() : '';
    let target: string | null = null;
    let how = '';
    if (await usableTarget(ssh, recorded)) {
      target = recorded;
      how = 'from the link record';
    } else if (await usableTarget(ssh, DEVICE.defaultLinkTarget)) {
      target = DEVICE.defaultLinkTarget;
      how = 'to the standard install, as nothing recorded where it pointed before';
    }
    if (target === null) {
      return {
        ok: false,
        reason:
          `${DEVICE.appLink} points at ${linked}, a build left by an earlier suite run, and nothing says what it should point at ` +
          `(no usable ${DEVICE.linkRecord}, no ${DEVICE.defaultLinkTarget}); point it at the right install by hand`,
      };
    }
    await ssh.exec(`ln -sfn ${shq(target)} ${shq(DEVICE.appLink)}`);
    await ssh.exec(`rm -f ${shq(DEVICE.linkRecord)}`);
    // Only the exact kind of file the install makes, and only now that nothing points at it.
    if (isSuiteAppImage(linked)) await ssh.exec(`rm -f ${shq(linked)}`);
    notes.push(`pointed ${DEVICE.appLink} back at ${target} ${how}; it was on ${linked}, left by an earlier run`);
  } else if (await exists(ssh, DEVICE.linkRecord)) {
    await ssh.exec(`rm -f ${shq(DEVICE.linkRecord)}`);
    notes.push('removed a link record an earlier run left beside the app link');
  }

  return { ok: true, notes };
}
