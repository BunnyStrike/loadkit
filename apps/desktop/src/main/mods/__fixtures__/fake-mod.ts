import type { ModRelease } from '../../../shared/mods';
import { digest } from '../../apply/mod-files';
/** A second, invented mod so nothing in the engine can still assume `Hunger`. Its files come from an NSIS-style
 *  installer, its config and saves are the game's to change, and it needs a pad. */
export const FAKE_MOD_FILES: Record<string, string> = {
  'fakemod/liblist.gam': 'game "Fake Mod"\n',
  'fakemod/config.cfg': 'sensitivity 3\n',
  'fakemod/cl_dlls/client.dll': 'client-dll-bytes',
  'fakemod/dlls/fake.dll': 'server-dll-bytes',
  'fakemod/maps/start.bsp': 'map-bytes',
};
export const fakeModFiles = (files: Record<string, string> = FAKE_MOD_FILES) =>
  Object.entries(files).map(([path, bytes]) => ({
    path,
    size: Buffer.byteLength(bytes),
    sha256: digest(Buffer.from(bytes)),
  }));
export const FAKE_MOD: ModRelease = {
  modId: 'fake-mod',
  releaseId: 'fake-mod-1',
  title: 'Fake Mod',
  archive: { format: 'zip', bytes: 1234, sha256: 'a'.repeat(64) },
  sourceUrl: 'https://example.com/fake-mod/',
  downloadUrl: 'https://files.example.com/fake-mod-setup.zip',
  root: 'fakemod',
  content: { os: 'windows', arch: 'x86' },
  launchArgs: ['-game', 'fakemod', '-console'],
  display: { aspect: '16:10', maxHeight: 900, restoreAfterExit: false },
  input: 'gamepad',
  mutablePaths: ['config.cfg', 'SAVE/'],
  ignore: [],
  maxFiles: 100,
  maxBytes: 10 * 1024 * 1024,
  unpack: { kind: 'nsis', installer: 'setup.exe', files: fakeModFiles() },
  tested: [],
  artwork: {},
};
