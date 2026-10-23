// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prefixBusy, readVideoMode, rememberVideoMode, restoreVideoMode, withVideoMode } from './goldsrc-video';

// Shaped like the Proton prefix's user.reg on James's Steam Machine.
const REG = `WINE REGISTRY Version 2
;; All keys relative to \\\\User

[Software\\\\Valve\\\\Half-Life\\\\Hunger\\\\Settings] 1792719396
#time=1dd628ef1994b54
#class="String"
"User Token 2"=""

[Software\\\\Valve\\\\Half-Life\\\\Settings] 1792719447
#time=1dd628f0f872b4a
#class="String"
"CrashInitializingVideoMode"=dword:00000000
"DisplayBPP"=dword:00000020
"DisplayHeight"=dword:00000870
"DisplayWidth"=dword:00000f00
"ScreenWindowed"=dword:00000000

[Software\\\\Valve\\\\Steam] 1792719434
"Rate"="30000"
`;
const FOUR_THREE = { width: 1440, height: 1080 };
const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});
async function prefix(text = REG) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'goldsrc-video-')));
  roots.push(root);
  const pfx = join(root, 'pfx');
  await mkdir(pfx);
  await writeFile(join(pfx, 'user.reg'), text, { mode: 0o640 });
  return { pfx, record: join(root, 'state/video-restore.json') };
}

it('reads and replaces only Half-Life’s mode values', () => {
  expect(readVideoMode(REG)).toEqual({ width: 3840, height: 2160 });
  const next = withVideoMode(REG, FOUR_THREE);
  expect(readVideoMode(next)).toEqual(FOUR_THREE);
  expect(next.replace('000005a0', '00000f00').replace('00000438', '00000870')).toBe(REG);
  expect(readVideoMode('WINE REGISTRY Version 2\n')).toBeNull();
});

it('remembers the user’s mode before a 4:3 launch and restores it after exit', async () => {
  const f = await prefix();
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE);
  // The engine saves the forced mode while the game runs.
  await writeFile(join(f.pfx, 'user.reg'), withVideoMode(REG, FOUR_THREE));
  expect(await restoreVideoMode(f.record, async () => true)).toBe('waiting');
  expect(await restoreVideoMode(f.record, async () => false)).toBe('restored');
  expect(await readFile(join(f.pfx, 'user.reg'), 'utf8')).toBe(REG);
  expect((await stat(join(f.pfx, 'user.reg'))).mode & 0o777).toBe(0o640);
  expect(await restoreVideoMode(f.record, async () => false)).toBe('none');
});

it('keeps a mode the user changed in-game and never overwrites the first remembered mode', async () => {
  const f = await prefix();
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE);
  await writeFile(join(f.pfx, 'user.reg'), withVideoMode(REG, FOUR_THREE));
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE); // second launch before a restore
  const mine = withVideoMode(REG, { width: 1920, height: 1080 });
  await writeFile(join(f.pfx, 'user.reg'), mine);
  expect(await restoreVideoMode(f.record, async () => false)).toBe('kept');
  expect(await readFile(join(f.pfx, 'user.reg'), 'utf8')).toBe(mine);
});

it('has nothing to remember on a first run or when the mode is already 4:3', async () => {
  const f = await prefix(withVideoMode(REG, FOUR_THREE));
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE);
  expect(await restoreVideoMode(f.record, async () => false)).toBe('none');
  await rememberVideoMode(f.record, join(f.pfx, 'missing'), FOUR_THREE);
  expect(await restoreVideoMode(f.record, async () => false)).toBe('none');
});

it('treats a running Wine server or a process in the prefix as busy', async () => {
  const proc = await realpath(await mkdtemp(join(tmpdir(), 'goldsrc-proc-')));
  roots.push(proc);
  await mkdir(join(proc, '5'));
  await writeFile(join(proc, '5/comm'), 'bash\n');
  await writeFile(join(proc, '5/environ'), 'HOME=/home/deck\0');
  expect(await prefixBusy('/p/pfx', proc)).toBe(false);
  await writeFile(join(proc, '5/environ'), 'WINEPREFIX=/p/pfx/\0');
  expect(await prefixBusy('/p/pfx', proc)).toBe(true);
  await writeFile(join(proc, '5/environ'), '');
  await writeFile(join(proc, '5/comm'), 'wineserver\n');
  expect(await prefixBusy('/p/pfx', proc)).toBe(true);
});

it('keeps the user’s mode when the screen (and so the forced mode) changes before a restore', async () => {
  const f = await prefix();
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE);
  await writeFile(join(f.pfx, 'user.reg'), withVideoMode(REG, FOUR_THREE));
  // Restore is still pending (another Proton game kept Wine busy); next launch on a Deck screen.
  const deck = { width: 1066, height: 800 };
  await rememberVideoMode(f.record, f.pfx, deck);
  await writeFile(join(f.pfx, 'user.reg'), withVideoMode(REG, deck));
  expect(await restoreVideoMode(f.record, async () => false)).toBe('restored');
  expect(readVideoMode(await readFile(join(f.pfx, 'user.reg'), 'utf8'))).toEqual({ width: 3840, height: 2160 });
});

it('clears a damaged record and a record whose prefix was reset', async () => {
  const f = await prefix();
  await mkdir(join(f.record, '..'), { recursive: true });
  await writeFile(f.record, '{not json');
  expect(await restoreVideoMode(f.record, async () => false)).toBe('none');
  await rememberVideoMode(f.record, f.pfx, FOUR_THREE);
  await rm(f.pfx, { recursive: true });
  expect(await restoreVideoMode(f.record, async () => false)).toBe('kept');
  expect(await restoreVideoMode(f.record, async () => false)).toBe('none');
});
