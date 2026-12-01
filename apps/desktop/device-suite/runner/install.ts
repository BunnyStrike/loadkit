// Puts the candidate AppImage on the device and points Steam's Loadkit tile at it, and copies
// the helper there. The candidate lands beside the real install under a name of its own, so the
// real AppImage is never overwritten; only the app link moves, and cleanup moves it back.
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEVICE } from './context';
import { execOk, shq, type Ssh } from './ssh';

export type Installed = { previousTarget: string; installedPath: string; sha256: string };

const HERE = new URL('.', import.meta.url);
const DEVICE_DIR = fileURLToPath(new URL('../device/', HERE));
// The benchmark's script, copied rather than assumed to be on the device: the suite must not
// depend on a superbench deploy having happened.
const SESSION_ENV_SCRIPT = fileURLToPath(new URL('../../../../bench/superbench/tools/session-env.sh', HERE));

/** Copies the Python helper (and the session-env script it runs under) to the device. */
export async function deployHelperFiles(
  ssh: Ssh,
  files: { deviceDir: string; sessionEnvScript: string } = { deviceDir: DEVICE_DIR, sessionEnvScript: SESSION_ENV_SCRIPT },
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(files.deviceDir);
  } catch {
    throw new Error(`device helper files not found at ${files.deviceDir}`);
  }
  await execOk(ssh, `mkdir -p ${shq(DEVICE.helperDir)}`);
  const remoteDir = `${DEVICE.helperDir}/`;
  for (const entry of entries) {
    // Compiled files, dotfiles, and test-only code (tests, and the fake restore steps they load) stay on the Mac.
    if (entry === '__pycache__' || entry.endsWith('.pyc') || entry.startsWith('.') || entry.startsWith('test_') || entry === 'fake_guard_deps.py') continue;
    await ssh.copy(join(files.deviceDir, entry), remoteDir);
  }
  await ssh.copy(files.sessionEnvScript, `${remoteDir}session-env.sh`);
}

function fileSha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// electron-builder names the AppImage `Loadkit-<version>-<arch>.AppImage`.
function versionOf(appImagePath: string): string {
  return /^Loadkit-(.+?)(?:-(?:x86_64|x64|amd64|arm64))?\.AppImage$/.exec(basename(appImagePath))?.[1] ?? 'unknown';
}

/** What the app link points at now. Throws if it is not a symlink, or still points at a suite install. */
export async function readAppLink(ssh: Ssh): Promise<string> {
  const r = await ssh.exec(`readlink ${shq(DEVICE.appLink)}`);
  const target = r.stdout.trim();
  if (r.code !== 0 || !target) throw new Error(`${DEVICE.appLink} is not a symlink, so it was not replaced`);
  if (basename(target).includes('-suite-')) {
    throw new Error(`${DEVICE.appLink} still points at ${target}, left by a previous run that did not restore it`);
  }
  return target;
}

async function remoteSha256(ssh: Ssh, path: string): Promise<string | null> {
  const r = await ssh.exec(`sha256sum ${shq(path)}`);
  return r.code === 0 ? (r.stdout.trim().split(/\s+/)[0] ?? null) : null;
}

export async function installCandidate(ssh: Ssh, appImagePath: string): Promise<Installed> {
  const previousTarget = await readAppLink(ssh);
  const sha256 = await fileSha256(appImagePath);
  const installedPath = `${DEVICE.applicationsDir}/Loadkit-${versionOf(appImagePath)}-suite-${sha256.slice(0, 12)}.AppImage`;
  await execOk(ssh, `mkdir -p ${shq(DEVICE.applicationsDir)}`);
  await ssh.copy(appImagePath, installedPath);
  const onDevice = await remoteSha256(ssh, installedPath);
  if (onDevice !== sha256) {
    await ssh.exec(`rm -f ${shq(installedPath)}`);
    throw new Error(`copied AppImage does not match: local ${sha256}, device ${onDevice ?? 'unreadable'}`);
  }
  await execOk(ssh, `chmod +x ${shq(installedPath)}`);
  // Before the link moves: what it pointed at is kept on the device, so a run that dies with the power cut can be put right later.
  await recordLinkTarget(ssh, previousTarget);
  await execOk(ssh, `ln -sfn ${shq(installedPath)} ${shq(DEVICE.appLink)}`);
  return { previousTarget, installedPath, sha256 };
}

/** Writes `target` into the link record beside the app link (see DEVICE.linkRecord). */
async function recordLinkTarget(ssh: Ssh, target: string): Promise<void> {
  const local = mkdtempSync(join(tmpdir(), 'device-suite-link-'));
  try {
    const path = join(local, 'record');
    writeFileSync(path, target);
    await ssh.copy(path, DEVICE.linkRecord);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
}

/** True when the installed candidate still has the sha it was installed with. */
export async function verifyUnchanged(ssh: Ssh, installed: Pick<Installed, 'installedPath' | 'sha256'>): Promise<boolean> {
  return (await remoteSha256(ssh, installed.installedPath)) === installed.sha256;
}
