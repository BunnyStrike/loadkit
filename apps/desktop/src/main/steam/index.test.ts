import { describe, it, expect, vi } from 'vitest';
import { createSteamService } from './index';
import { gridAppId, shortcutId } from './appid';
import { parse, serialize, type ShortcutsObject } from './vdf';

// The same derivation index.ts uses (steamLaunchSpec(entry, 'linux').exe is the flatpak path for
// every web entry) — computed, not hardcoded, so the fixtures can't drift from the real ids.
const gidFor = (name: string) => gridAppId('/usr/bin/flatpak', name);

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

// Pre-populates a user's shortcuts.vdf with an already-added shortcut, the way a real one
// would look after a prior addToSteam — refreshArtwork only ever reads this, never writes it.
function withExistingShortcut(d: ReturnType<typeof fakeDeps>, userId: string, name: string) {
  const obj: ShortcutsObject = { shortcuts: [{ AppName: name, Exe: '/usr/bin/flatpak', LaunchOptions: '' }] };
  d.files.set(`/steam/userdata/${userId}/config/shortcuts.vdf`, serialize(obj));
}

function fakeDeps() {
  const files = new Map<string, Buffer>(); // shortcutsVdf path -> buffer
  const written: string[] = [];
  const images = new Set<string>(); // paths pushArtwork has actually written, backing imageExists
  const renames: Array<[string, string]> = []; // every temp -> target swap, in order
  return {
    platform: 'linux' as NodeJS.Platform,
    loadkitExe: '/opt/Loadkit',
    home: '/home/deck',
    root: '/steam',
    users: [
      { id: '1', configDir: '/steam/userdata/1/config', shortcutsVdf: '/steam/userdata/1/config/shortcuts.vdf', gridDir: '/steam/userdata/1/config/grid' },
      { id: '2', configDir: '/steam/userdata/2/config', shortcutsVdf: '/steam/userdata/2/config/shortcuts.vdf', gridDir: '/steam/userdata/2/config/grid' },
    ],
    chromePresent: true,
    files, written, images, renames,
    readFile: (p: string) => files.get(p) ?? null,
    writeFile: (p: string, b: Buffer) => { files.set(p, b); },
    // Models renameSync over a Map: the destination only ever sees a COMPLETE buffer, which is
    // the whole point of the temp-then-rename dance in writeShortcuts.
    rename: (from: string, to: string) => {
      const b = files.get(from);
      if (b === undefined) throw new Error(`ENOENT: ${from}`);
      files.delete(from);
      files.set(to, b);
      renames.push([from, to]);
    },
    removeFile: (p: string) => { files.delete(p); },
    ensureDir: () => {},
    fetchBuf: async (_url: string) => Buffer.from('img'),
    toJpeg: (b: Buffer) => b,
    toPng: (b: Buffer) => b,
    writeImage: (p: string) => { images.add(p); written.push(p); },
    imageExists: (p: string) => images.has(p),
    removeImage: (p: string) => { images.delete(p); },
    realpath: (p: string) => p, // identity: these fixtures have no symlinks
  };
}

describe('SteamService.addToSteam', () => {
  it('writes a shortcut + artwork to every user and flags restart', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    const res = await svc.addToSteam({ ...entry, art: { ...entry.art, 'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l' } } });
    expect(res.added).toBe(true);
    expect(res.needsSteamRestart).toBe(true);
    // one shortcuts.vdf written per user
    expect(d.files.has('/steam/userdata/1/config/shortcuts.vdf')).toBe(true);
    expect(d.files.has('/steam/userdata/2/config/shortcuts.vdf')).toBe(true);
    // artwork written into both grid dirs
    expect(d.written.some((p) => p.startsWith('/steam/userdata/1/config/grid/'))).toBe(true);
    expect(d.written.some((p) => p.startsWith('/steam/userdata/2/config/grid/'))).toBe(true);
  });

  // End-to-end guard for the bug this branch exists to fix: an installed app must get a
  // shortcut that launches the APP. Asserting on the bytes actually written to shortcuts.vdf
  // (not on steamLaunchSpec's return) is what makes this catch a regression anywhere in the
  // add path, including a caller that forgets to thread `home` through.
  it('an installed flatpak app gets a shortcut that launches the app, not a browser', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    const prism = { ...entry, id: 'prism', name: 'Prism Launcher',
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' }] };
    await svc.addToSteam(prism);
    const written = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!) as ShortcutsObject;
    const sc = written.shortcuts.find((s) => s.AppName === 'Prism Launcher')!;
    expect(sc.LaunchOptions).toBe('run -- org.prismlauncher.PrismLauncher');
    expect(sc.LaunchOptions).not.toContain('com.google.Chrome');
    expect(sc.LaunchOptions).not.toContain('https://netflix.com');
  });

  it('a corrupt user vdf is skipped with a warning; other users still succeed', async () => {
    const d = fakeDeps();
    // Force user 1 corrupt deterministically: readFile THROWS for that path.
    const baseRead = d.readFile;
    d.readFile = (p: string) => {
      if (p === '/steam/userdata/1/config/shortcuts.vdf') throw new Error('EIO corrupt');
      return baseRead(p);
    };
    const svc = createSteamService(d);
    const res = await svc.addToSteam(entry);
    expect(res.warnings.some((w) => w.includes('user 1'))).toBe(true);
    expect(res.added).toBe(true); // user 2 still succeeded
    expect(d.files.has('/steam/userdata/1/config/shortcuts.vdf')).toBe(false); // user 1 never written
    expect(d.files.has('/steam/userdata/2/config/shortcuts.vdf')).toBe(true);
  });

  // Steam reads shortcuts.vdf's `icon` field as a filesystem path. Pointing it at a file that
  // doesn't exist just gives Steam a broken reference, so the path is only wired up once
  // pushArtwork has actually put a file there.
  it('wires the resolved icon into the shortcut icon field, once the file actually exists', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    await svc.addToSteam({ ...entry, art: { ...entry.art, icon: { url: 'i' } } });
    const obj = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!);
    const iconField = obj.shortcuts[0].icon as string;
    // Points at a real, actually-written file — not just a plausible-looking path.
    expect(iconField).toMatch(/^\/steam\/userdata\/1\/config\/grid\/.+_icon\.png$/);
    expect(d.images.has(iconField)).toBe(true);
  });

  // Same atomic write as refreshSelfArtwork - shortcuts.vdf is never truncated in place.
  it('replaces each user shortcuts.vdf via a same-directory temp file and a rename', async () => {
    const d = fakeDeps();
    await createSteamService(d).addToSteam(entry);
    expect(d.renames.map(([, to]) => to)).toEqual([
      '/steam/userdata/1/config/shortcuts.vdf',
      '/steam/userdata/2/config/shortcuts.vdf',
    ]);
    expect(d.renames.every(([from, to]) => from.startsWith(`${to}.`))).toBe(true);
  });

  it('leaves the shortcut icon field empty when no icon asset resolves', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    await svc.addToSteam(entry); // no icon in art
    const obj = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!);
    expect(obj.shortcuts[0].icon).toBe('');
  });
});

describe('SteamService.refreshArtwork', () => {
  // The repair population: the shortcut already exists, so addToSteam is unreachable from the
  // UI (Detail.tsx swaps in "Remove from Steam" once isAddedToSteam is true). This is the ONLY
  // path that can fix art on a machine that added its shortcut before ART_VERSION 2.
  it('re-pushes art for shortcuts ALREADY in shortcuts.vdf', async () => {
    const d = fakeDeps();
    withExistingShortcut(d, '1', 'Netflix');
    withExistingShortcut(d, '2', 'Netflix');
    const svc = createSteamService(d);
    await svc.refreshArtwork([{ ...entry, name: 'Netflix', art: { ...entry.art, 'capsule-wide': { url: 'k' } } }]);
    expect(d.written.some((p) => /^\/steam\/userdata\/1\/config\/grid\/\d+\.jpg$/.test(p))).toBe(true);
    expect(d.written.some((p) => /^\/steam\/userdata\/2\/config\/grid\/\d+\.jpg$/.test(p))).toBe(true);
  });

  // `installSource` is an unvalidated free-text field in the catalog, so an operator CAN
  // publish a flatpak entry without one. steamLaunchSpec fails closed on it (correct), which
  // means refreshArtwork — called at startup over the WHOLE catalog — must not let one bad
  // row abort art repair for every other app.
  it('skips an entry whose launch spec cannot be built, and still repairs the others', async () => {
    const d = fakeDeps();
    // Both already added, broken one FIRST so a thrown spec would abort before Netflix.
    d.files.set('/steam/userdata/1/config/shortcuts.vdf', serialize({ shortcuts: [
      { AppName: 'Broken App', Exe: '/usr/bin/flatpak', LaunchOptions: '' },
      { AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: '' },
    ] }));
    const broken = { ...entry, id: 'broken', name: 'Broken App',
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: '' }] };
    const netflix = { ...entry, name: 'Netflix', art: { ...entry.art, 'capsule-wide': { url: 'k' } } };
    const svc = createSteamService(d);
    const warnings = await svc.refreshArtwork([broken, netflix]);
    expect(warnings.some((w) => w.includes('Broken App'))).toBe(true);
    expect(d.written.some((p) => /^\/steam\/userdata\/1\/config\/grid\/\d+\.jpg$/.test(p))).toBe(true);
  });

  // The rule that must not be broken: refreshArtwork repairs art for shortcuts the user already
  // chose to add. It must NEVER enroll anything — no shortcut created, no art written for it.
  it('does NOT add a shortcut, or write any art, for an entry that was never added', async () => {
    const d = fakeDeps();
    const svc = createSteamService(d);
    await svc.refreshArtwork([{ ...entry, name: 'Hulu' }]);
    expect(d.files.has('/steam/userdata/1/config/shortcuts.vdf')).toBe(false);
    expect(d.files.has('/steam/userdata/2/config/shortcuts.vdf')).toBe(false);
    expect(d.written.length).toBe(0);
  });

  // Pins the same rule from the write side: even for an entry that DOES already have a
  // shortcut, refreshArtwork must never call writeFile (shortcuts.vdf is read-only to it).
  it('never writes shortcuts.vdf, even when repairing an existing shortcut', async () => {
    const d = fakeDeps();
    withExistingShortcut(d, '1', 'Netflix');
    const writeFileSpy = vi.spyOn(d, 'writeFile');
    const svc = createSteamService(d);
    await svc.refreshArtwork([{ ...entry, name: 'Netflix', art: { ...entry.art, 'capsule-wide': { url: 'k' } } }]);
    expect(writeFileSpy).not.toHaveBeenCalled();
  });

  // CRITICAL finding (whole-branch review): every test above drives ONE entry, and that is what
  // hid the bug. A Steam user has ONE grid dir for their entire library, so refreshArtwork loops
  // N entries against the SAME directory. With a per-DIRECTORY version stamp, entry #1 repaired
  // its slots and stamped the dir, and entries #2..n then hit `current === true` and skipped
  // every slot whose file already existed — i.e. the wrong-ratio capsules and JPEG logos left by
  // the OLD mapping, now permanently marked repaired. The branch's entire answer to "machines
  // that already added shortcuts keep the broken art" would have fixed exactly one shortcut per
  // machine. The pre-seeded `images` set below is the load-bearing part: this must run against
  // ACCUMULATED on-disk state (a machine that added both shortcuts before the fix), not a fresh
  // deps() per entry.
  it('repairs EVERY existing shortcut, not just the first, against one shared grid dir', async () => {
    const d = fakeDeps();
    withExistingShortcut(d, '1', 'Netflix');
    // Second shortcut in the SAME user's vdf, so both are repaired in one pass over one gridDir.
    const obj: ShortcutsObject = { shortcuts: [
      { AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: '' },
      { AppName: 'Hulu', Exe: '/usr/bin/flatpak', LaunchOptions: '' },
    ] };
    d.files.set('/steam/userdata/1/config/shortcuts.vdf', serialize(obj));

    // Both shortcuts' art is already on disk, written by the OLD (ART_VERSION 1) mapping: the
    // hero in the 2.14:1 capsule slot, the logo flattened to JPEG. No stamp of any kind exists,
    // exactly like a machine that added its shortcuts before this branch.
    const grid = '/steam/userdata/1/config/grid';
    const stale = [gidFor('Netflix'), gidFor('Hulu')].flatMap((g) => [`${grid}/${g}.jpg`, `${grid}/${g}p.jpg`]);
    for (const p of stale) d.images.add(p);

    const svc = createSteamService(d);
    const art = { 'cover-2:3': { url: 'c' }, 'capsule-wide': { url: 'k' } };
    await svc.refreshArtwork([
      { ...entry, id: 'netflix', name: 'Netflix', art },
      { ...entry, id: 'hulu', name: 'Hulu', art },
    ]);

    // EVERY stale file is rewritten — asserted per entry, so "the first one was repaired" is not
    // enough to pass. The second entry is the one a per-directory stamp silently skips.
    for (const p of stale) expect(d.written).toContain(p);
  });

  it('is a no-op on the second run (the ART_VERSION stamp is current)', async () => {
    const d = fakeDeps();
    withExistingShortcut(d, '1', 'Netflix');
    withExistingShortcut(d, '2', 'Netflix');
    const svc = createSteamService(d);
    const withArt = { ...entry, name: 'Netflix', art: { ...entry.art, 'capsule-wide': { url: 'k' } } };
    await svc.refreshArtwork([withArt]);
    const first = d.written.length;
    await svc.refreshArtwork([withArt]);
    expect(d.written.length).toBe(first);
  });
});

describe('SteamService.removeFromSteam', () => {
  // Being unable to REMOVE a shortcut is the worst outcome of failing closed: the user is
  // stuck with a broken entry in their Steam library and no way back. Removal keys off the
  // AppName, so it does not need the launch spec at all — only the art cleanup does.
  it('removes the shortcut even when the launch spec cannot be built', async () => {
    const d = fakeDeps();
    withExistingShortcut(d, '1', 'Broken App');
    const broken = { ...entry, id: 'broken', name: 'Broken App',
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: '' }] };
    const svc = createSteamService(d);
    await svc.removeFromSteam(broken);
    const obj = parse(d.files.get('/steam/userdata/1/config/shortcuts.vdf')!) as ShortcutsObject;
    expect(obj.shortcuts.some((s) => s.AppName === 'Broken App')).toBe(false);
  });
});

describe('SteamService.getStatus', () => {
  it('reports installed + user count + chrome', () => {
    const svc = createSteamService(fakeDeps());
    const s = svc.getStatus();
    expect(s).toEqual({ steamInstalled: true, userCount: 2, chrome: 'present' });
  });
});

describe('SteamService.refreshSelfArtwork', () => {
  const APPIMAGE = '/home/deck/Applications/Loadkit-x86_64.AppImage';

  const selfVdf = (over: Record<string, unknown> = {}): ShortcutsObject => ({
    shortcuts: [{ AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', icon: '', ...over }],
  });

  // fakeDeps declares two users; seed only user 1 unless a test says otherwise. User 2 has no
  // file, so readUserShortcuts returns emptyShortcuts() there - no match, and no warning.
  const seed = (d: ReturnType<typeof fakeDeps>, obj: ShortcutsObject, userId = '1') =>
    d.files.set(`/steam/userdata/${userId}/config/shortcuts.vdf`, serialize(obj));

  const savedFor = (d: ReturnType<typeof fakeDeps>, userId = '1') =>
    parse(d.files.get(`/steam/userdata/${userId}/config/shortcuts.vdf`)!);

  it('does nothing off Linux, where ownExe is null', async () => {
    const d = fakeDeps();
    seed(d, selfVdf());
    expect(await createSteamService(d).refreshSelfArtwork(null)).toEqual([]);
    expect(d.written).toEqual([]);
  });

  it('writes every art slot for our own shortcut', async () => {
    const d = fakeDeps();
    seed(d, selfVdf());
    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(warnings).toEqual([]);
    expect(d.written.some((p) => p.endsWith('p.jpg'))).toBe(true);       // cover 2:3
    expect(d.written.some((p) => p.endsWith('_hero.jpg'))).toBe(true);
    expect(d.written.some((p) => p.endsWith('_logo.png'))).toBe(true);
    expect(d.written.some((p) => p.endsWith('_icon.png'))).toBe(true);
    // grid files land in the matched user's dir, not some other user's
    expect(d.written.every((p) => p.startsWith('/steam/userdata/1/config/grid/'))).toBe(true);
  });

  it('fills an empty icon field and changes nothing else on the entry', async () => {
    const d = fakeDeps();
    seed(d, selfVdf({ LaunchOptions: '--flag' }));
    await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    const saved = savedFor(d);
    expect(saved.shortcuts).toHaveLength(1);
    expect(String(saved.shortcuts[0].icon)).toContain('_icon.png');
    expect(saved.shortcuts[0].AppName).toBe('Loadkit');
    expect(saved.shortcuts[0].LaunchOptions).toBe('--flag');
    expect(saved.shortcuts[0].Exe).toBe(APPIMAGE);
  });

  it('never overwrites an icon the user already set', async () => {
    const d = fakeDeps();
    seed(d, selfVdf({ icon: '/home/deck/mine.png' }));
    await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(String(savedFor(d).shortcuts[0].icon)).toBe('/home/deck/mine.png');
  });

  it('never enrols a shortcut when Loadkit has not been added', async () => {
    const d = fakeDeps();
    seed(d, { shortcuts: [{ AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: '' }] });
    expect(await createSteamService(d).refreshSelfArtwork(APPIMAGE)).toEqual([]);
    expect(savedFor(d).shortcuts).toHaveLength(1);
    expect(savedFor(d).shortcuts[0].AppName).toBe('Netflix');
    expect(d.written).toEqual([]);
  });

  it('keeps the grid art when shortcuts.vdf cannot be written', async () => {
    const d = fakeDeps();
    seed(d, selfVdf());
    d.writeFile = () => { throw new Error('EACCES'); };
    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('EACCES');
    expect(d.written.some((p) => p.endsWith('_hero.jpg'))).toBe(true); // art still landed
  });

  it('does not point Steam at an icon that failed to download', async () => {
    const d = fakeDeps();
    seed(d, selfVdf());
    d.fetchBuf = async (url: string) => {
      if (url.endsWith('icon.png')) throw new Error('offline');
      return Buffer.from('img');
    };
    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(warnings.some((w) => w.includes('_icon.png'))).toBe(true);
    expect(String(savedFor(d).shortcuts[0].icon)).toBe(''); // left empty, not a dangling path
  });

  it('handles a machine with no Steam users at all', async () => {
    const d = fakeDeps();
    d.users = [];
    expect(await createSteamService(d).refreshSelfArtwork(APPIMAGE)).toEqual([]);
  });

  // Guards the fix-round-1 finding: self.index is captured at discovery, BEFORE the awaited
  // pushArtwork (a real async gap - network fetches). If shortcuts.vdf is rewritten during that
  // gap in a way that shifts array order, the re-read must notice the entry at self.index is no
  // longer the one discovery matched (AppName/Exe changed) and refuse to write, rather than
  // silently painting the icon field onto whatever now sits there.
  it('re-verifies entry identity before writing: a reorder during the async gap skips the write', async () => {
    const d = fakeDeps();
    const loadkitEntry = { AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', icon: '' };
    const otherEntry = { AppName: 'Other App', Exe: '/usr/bin/other', LaunchOptions: '', icon: '' };
    const original = serialize({ shortcuts: [loadkitEntry, otherEntry] }); // Loadkit at index 0
    const reordered = serialize({ shortcuts: [otherEntry, loadkitEntry] }); // now at index 1
    const path = '/steam/userdata/1/config/shortcuts.vdf';
    d.files.set(path, original);
    let calls = 0;
    const baseReadFile = d.readFile;
    d.readFile = (p: string) => {
      if (p !== path) return baseReadFile(p);
      calls += 1;
      return calls === 1 ? original : reordered; // discovery sees `original`, the re-read sees `reordered`
    };

    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);

    expect(warnings.some((w) => w.includes('changed under us'))).toBe(true);
    // Nothing was ever written back - the file on disk is the untouched `original` buffer, and
    // in particular Loadkit's own entry (still at its original index 0) never got an icon,
    // proving the mismatch was caught BEFORE any write, not just that some write happened to
    // land on the right entry anyway.
    const saved = parse(d.files.get(path)!);
    expect(saved.shortcuts[0].AppName).toBe('Loadkit');
    expect(String(saved.shortcuts[0].icon ?? '')).toBe('');
    expect(saved.shortcuts[1].AppName).toBe('Other App');
    expect(String(saved.shortcuts[1].icon ?? '')).toBe('');
  });

  // vdf.ts accepts either key casing, so a lowercase-keyed file reaches this path. Exact-case
  // reads made the whole feature a silent no-op on such a machine: no art, no icon, no warning.
  it('writes art and fills the icon for an entry whose keys are lowercase', async () => {
    const d = fakeDeps();
    seed(d, { shortcuts: [{ appname: 'Loadkit', exe: APPIMAGE, launchoptions: '', icon: '' }] as never });
    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(warnings).toEqual([]);
    expect(d.written.some((p) => p.endsWith('_hero.jpg'))).toBe(true);
    expect(String(savedFor(d).shortcuts[0].icon)).toContain('_icon.png');
  });

  // The patch must go through the entry's EXISTING icon key. Adding a second `icon` beside a
  // stored `Icon` leaves the entry carrying both, only one of which Steam reads.
  it('patches the existing Icon key rather than adding a second one', async () => {
    const d = fakeDeps();
    seed(d, { shortcuts: [{ AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', Icon: '' }] as never });
    await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    const saved = savedFor(d).shortcuts[0] as Record<string, unknown>;
    const iconKeys = Object.keys(saved).filter((k) => k.toLowerCase() === 'icon');
    expect(iconKeys).toEqual(['Icon']);
    expect(String(saved.Icon)).toContain('_icon.png');
  });

  // The grid id Steam actually reads is the entry's own appid. Deriving it from Exe + AppName
  // only works while both are unchanged since creation - a rename breaks it, and the art then
  // lands under a filename Steam never opens (blank tile, no error anywhere).
  it("keys the grid files on the entry's own appid after the user renamed the shortcut", async () => {
    const d = fakeDeps();
    seed(d, { shortcuts: [{
      AppName: 'my couch thing', Exe: APPIMAGE, LaunchOptions: '', icon: '',
      appid: shortcutId(APPIMAGE, 'Loadkit'),
    }] as never });
    await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    const gid = gridAppId(APPIMAGE, 'Loadkit');
    expect(d.written).toContain(`/steam/userdata/1/config/grid/${gid}_hero.jpg`);
    expect(String(savedFor(d).shortcuts[0].icon)).toBe(`/steam/userdata/1/config/grid/${gid}_icon.png`);
  });

  it('matches nothing when our own exe resolves to a blank string', async () => {
    const d = fakeDeps();
    seed(d, { shortcuts: [{ AppName: 'No exe', Exe: '', LaunchOptions: '', icon: '' }] as never });
    expect(await createSteamService(d).refreshSelfArtwork('')).toEqual([]);
    expect(d.written).toEqual([]);
    expect(String(savedFor(d).shortcuts[0].icon)).toBe('');
  });

  // shortcuts.vdf holds the user's entire non-Steam library, and this path now runs unattended
  // on every launch. The write goes to a temp file in the same directory and is swapped in with
  // a rename, so a crash mid-write can never leave a truncated library behind.
  it('replaces shortcuts.vdf atomically: temp file first, then a rename onto the target', async () => {
    const d = fakeDeps();
    seed(d, selfVdf());
    const path = '/steam/userdata/1/config/shortcuts.vdf';
    await createSteamService(d).refreshSelfArtwork(APPIMAGE);
    expect(d.renames).toHaveLength(1);
    const [from, to] = d.renames[0];
    expect(to).toBe(path);
    expect(from).not.toBe(path);            // never written over in place
    expect(from.startsWith(`${path}.`)).toBe(true); // same directory, so the rename is atomic
    expect(d.files.has(from)).toBe(false);  // and the temp file does not linger
  });

  it('leaves the original shortcuts.vdf intact when the write dies partway', async () => {
    const d = fakeDeps();
    seed(d, selfVdf({ LaunchOptions: '--flag' }));
    const path = '/steam/userdata/1/config/shortcuts.vdf';
    const original = d.files.get(path)!;
    // Half-written temp, then the process dies before the swap.
    d.rename = () => { throw new Error('ENOSPC'); };

    const warnings = await createSteamService(d).refreshSelfArtwork(APPIMAGE);

    expect(warnings.some((w) => w.includes('ENOSPC'))).toBe(true);
    expect(d.files.get(path)).toBe(original); // byte-identical: the library survived
    expect(parse(original).shortcuts[0].LaunchOptions).toBe('--flag');
    expect([...d.files.keys()].filter((k) => k.startsWith(`${path}.`))).toEqual([]); // temp cleaned up
  });

  // Closes the reviewer's Minor too: the existing single-entry tests can't tell "touched only
  // the matched entry" from "touched the whole file". A realistic library has other shortcuts
  // around Loadkit's; they must survive byte-identical.
  it('touches only the matched entry when the library has other shortcuts', async () => {
    const d = fakeDeps();
    const netflix = { AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: '--net', icon: '/home/deck/netflix.png' };
    const spotify = { AppName: 'Spotify', Exe: '/usr/bin/spotify', LaunchOptions: '', icon: '' };
    const loadkitEntry = { AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', icon: '' };
    seed(d, { shortcuts: [netflix, loadkitEntry, spotify] });

    await createSteamService(d).refreshSelfArtwork(APPIMAGE);

    const saved = savedFor(d);
    expect(saved.shortcuts).toHaveLength(3);
    expect(saved.shortcuts[0]).toEqual(netflix);
    expect(saved.shortcuts[2]).toEqual(spotify);
    expect(saved.shortcuts[1].AppName).toBe('Loadkit');
    expect(String(saved.shortcuts[1].icon)).toContain('_icon.png');
  });
});
