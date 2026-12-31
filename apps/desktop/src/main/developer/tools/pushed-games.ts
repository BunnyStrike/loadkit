import type { DeveloperAccessResult, DeveloperPushedGame, DeveloperPushedGameBuild } from '../../../shared/types';

/**
 * Games a developer copies here over SSH to test (LOAD-181). Laid out as
 *
 *   <inbox>/games/<game>/<track>/<build>/loadkit-game.json   what it is and how to start it
 *   <inbox>/games/<game>/<track>/<build>/files/...           the game itself
 *
 * `scripts/push-game.mjs` uploads into a `.uploading-*` folder and renames it when everything has
 * arrived, so a build that can be seen here is always whole. A track is a line of builds ("dev",
 * "beta", "demo"); the device follows one track per game and plays its newest build.
 *
 * Nothing here starts by itself: only a person pressing Play, or the agent tool when both switches are on.
 */

export const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const TRACK_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** UTC time, then an optional commit: sorts by age as text. */
export const BUILD_RE = /^\d{8}-\d{6}(?:-[A-Za-z0-9]{1,40})?$/;
export const MANIFEST_NAME = 'loadkit-game.json';
export const RUN_LOG_NAME = 'last-run.log';
/** Beside the log: the process group and start time of the build's last run. */
export const RUN_NAME = '.last-run';
export const FOLLOWED_NAME = '.followed.json';
/** Builds kept per track. Older ones are deleted when a newer one arrives. */
export const KEEP_BUILDS = 3;
const MANIFEST_LIMIT = 16 * 1024;
const LOG_TAIL_BYTES = 64 * 1024;
const KILL_AFTER_MS = 5_000;
/** How often a game is checked once its own process has gone but others it started may not have. */
const GROUP_POLL_MS = 500;
/** The library id of a pushed game (store 'manual'). It can't clash with a manual game's UUID. */
export const PUSHED_APP_ID_PREFIX = 'pushed:';

export interface PushedGamesFs {
  mkdirSync(p: string, o: { recursive: true; mode: number }): unknown;
  chmodSync(p: string, mode: number): void;
  readdirSync(p: string): string[];
  lstatSync(p: string): { isFile(): boolean; isDirectory(): boolean; size: number };
  realpathSync(p: string): string;
  readFileSync(p: string, enc: 'utf8'): string;
  writeFileSync(p: string, data: string, o: { mode: number }): void;
  /** Up to `bytes` from the start of a file. */
  readHead(p: string, bytes: number): Buffer;
  /** Up to `bytes` from the end of a file. */
  readTail(p: string, bytes: number): string;
  openSync(p: string, flags: 'w', mode: number): number;
  closeSync(fd: number): void;
  rmSync(p: string, o: { recursive: true; force: true }): void;
}

export interface GameChild {
  pid?: number;
  once(event: 'spawn', l: () => void): unknown;
  once(event: 'error', l: (e: Error) => void): unknown;
  once(event: 'exit', l: (code: number | null, signal: string | null) => void): unknown;
  unref(): void;
}

export interface PushedGamesDeps {
  /** `<inbox>/games`. */
  dir: string;
  fs: PushedGamesFs;
  join: (...p: string[]) => string;
  dirname: (p: string) => string;
  sep: string;
  /** Starts the game in its own process group, with stdout and stderr going to `logFd`. */
  spawn: (file: string, args: string[], o: { cwd: string; logFd: number; run: string }) => GameChild;
  /** Signals a whole process group. */
  killGroup: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  /** Whether anything in the group still runs: a game started by a wrapper script outlives the script. */
  groupAlive: (pid: number) => boolean;
  /** Games an earlier Loadkit started that still run, with the `run` it gave to `spawn`. */
  findRuns: () => Array<{ pid: number; run: string }>;
  setTimeout: (fn: () => void, ms: number) => unknown;
  /** How long a game gets to close by itself. */
  killAfterMs?: number;
  now: () => number;
  /** The set of games, their builds or what is running changed. */
  onChanged: () => void;
  /** The library entries themselves changed (not just what is running). */
  onLibraryChanged: () => void;
  log: (m: string) => void;
}

type Manifest = { name: string; exec: string; args: string[]; notes?: string };

/** The manifest, or why it can't be used. */
export function parseManifest(text: string): Manifest | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return `${MANIFEST_NAME} isn't valid JSON.`; }
  if (!raw || typeof raw !== 'object') return `${MANIFEST_NAME} isn't valid.`;
  const r = raw as Record<string, unknown>;
  if (r['format'] !== 1) return 'Made for a different version of Loadkit.';
  const { name, exec, args, notes } = r;
  if (typeof name !== 'string' || !name.trim() || name.length > 80) return 'The game needs a name of up to 80 characters.';
  if (typeof exec !== 'string' || !exec || exec.length > 512 || exec.includes('\0') || exec.startsWith('/') || exec.split(/[\\/]/).includes('..')) return 'The file to start must be inside the build.';
  if (args !== undefined && (!Array.isArray(args) || args.length > 50 || args.some(a => typeof a !== 'string' || a.length > 1000 || a.includes('\0')))) return "The start options aren't valid.";
  return { name: name.trim(), exec, args: (args as string[] | undefined) ?? [], ...(typeof notes === 'string' && notes.trim() ? { notes: notes.trim().slice(0, 500) } : {}) };
}

/** Why this file can't be started here, or null. */
export function execProblem(head: Buffer): string | null {
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return null;
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return null;
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return "This is a Windows build. Loadkit can only run pushed Linux builds for now.";
  return "The file to start isn't a Linux program or script.";
}

type FoundBuild = DeveloperPushedGameBuild & { dir: string; manifest?: Manifest; execPath?: string };
type FoundGame = { id: string; tracks: Map<string, FoundBuild[]> };
type Running = {
  pid: number; track: string; build: string; startedAt: number;
  /** Started by this Loadkit, so an exit event is coming. False for a game taken back after a restart. */
  child: boolean;
  /** How the process Loadkit started ended, while others in its group still run. */
  exit?: { code: number | null; signal: string | null };
  ended: Promise<void>; end: () => void;
};
const newRun = (r: Pick<Running, 'pid' | 'child' | 'track' | 'build' | 'startedAt'>): Running => {
  let end!: () => void;
  const ended = new Promise<void>((r2) => { end = r2; });
  return { ...r, ended, end };
};

export function createPushedGames(deps: PushedGamesDeps) {
  const { fs, join } = deps;
  let games = new Map<string, FoundGame>();
  let shown = '[]';
  let shownLibrary = '[]';
  const running = new Map<string, Running>();
  const starting = new Set<string>();
  const lastRuns = new Map<string, NonNullable<DeveloperPushedGame['lastRun']>>();

  let adopted = false;

  /** The game is over once nothing in its group runs. Until then, keep checking. */
  const settle = (id: string, run: Running): void => {
    if (running.get(id) !== run) return;
    // The process can be gone a moment before its exit event says how it ended. The event comes back here.
    if (run.child && !run.exit) return;
    if (deps.groupAlive(run.pid)) { deps.setTimeout(() => settle(id, run), GROUP_POLL_MS); return; }
    running.delete(id);
    lastRuns.set(id, { track: run.track, build: run.build, endedAt: deps.now(), code: run.exit?.code ?? null, signal: run.exit?.signal ?? null });
    run.end();
    announce();
  };
  /** Once, before the first scan can prune anything: take back games that outlived the last Loadkit. */
  const adopt = (): void => {
    if (adopted) return;
    adopted = true;
    for (const { pid, run } of deps.findRuns()) {
      const [id, track, build, at] = run.split('/');
      if (!id || !track || !build || !GAME_ID_RE.test(id) || !TRACK_RE.test(track) || !BUILD_RE.test(build) || running.has(id)) continue;
      // Something the game started that moved to a group of its own (a crash reporter, a browser) carries the same mark. It isn't the game.
      let started: string;
      try { started = fs.readFileSync(join(deps.dir, id, track, build, RUN_NAME), 'utf8'); } catch { continue; }
      if (started !== `${pid} ${at}`) continue;
      const r = newRun({ pid, child: false, track, build, startedAt: Number(at) || deps.now() });
      running.set(id, r);
      settle(id, r);
    }
  };

  const isDir = (p: string): boolean => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
  const names = (p: string, re: RegExp): string[] => {
    try { return fs.readdirSync(p).filter(n => re.test(n) && isDir(join(p, n))).sort(); } catch { return []; }
  };

  const followedPath = join(deps.dir, FOLLOWED_NAME);
  const readFollowed = (): Record<string, string> => {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(followedPath, 'utf8'));
      return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([g, t]) => GAME_ID_RE.test(g) && typeof t === 'string' && TRACK_RE.test(t))) : {};
    } catch { return {}; }
  };

  const readBuild = (dir: string, build: string): FoundBuild => {
    const bad = (problem: string): FoundBuild => ({ build, valid: false, problem, dir });
    const manifestPath = join(dir, MANIFEST_NAME);
    let text: string;
    try {
      const st = fs.lstatSync(manifestPath);
      if (!st.isFile() || st.size > MANIFEST_LIMIT) return bad(`${MANIFEST_NAME} isn't valid.`);
      text = fs.readFileSync(manifestPath, 'utf8');
    } catch { return bad(`${MANIFEST_NAME} is missing.`); }
    const manifest = parseManifest(text);
    if (typeof manifest === 'string') return bad(manifest);
    try {
      const root = fs.realpathSync(join(dir, 'files'));
      const execPath = fs.realpathSync(join(root, manifest.exec));
      // A link inside the build must not lead out of it.
      if (!execPath.startsWith(root + deps.sep) || !fs.lstatSync(execPath).isFile()) return bad('The file to start must be inside the build.');
      const problem = execProblem(fs.readHead(execPath, 4));
      if (problem) return bad(problem);
      return { build, valid: true, ...(manifest.notes ? { notes: manifest.notes } : {}), dir, manifest, execPath };
    } catch { return bad(`Couldn't find ${manifest.exec} in the build.`); }
  };

  /** The track this device plays: the chosen one while it still has builds, else the one pushed to last. */
  const followedTrack = (g: FoundGame, followed: Record<string, string>): string => {
    const chosen = followed[g.id];
    if (chosen && g.tracks.has(chosen)) return chosen;
    return [...g.tracks].sort(([, a], [, b]) => (a[0]!.build < b[0]!.build ? 1 : -1))[0]![0];
  };
  const newest = (g: FoundGame, track: string): FoundBuild | undefined => g.tracks.get(track)?.find(b => b.valid);
  const title = (g: FoundGame, track: string): string => {
    const all = [...(g.tracks.get(track) ?? []), ...[...g.tracks.values()].flat()];
    return all.find(b => b.manifest)?.manifest?.name ?? g.id;
  };

  const list = (): DeveloperPushedGame[] => {
    const followed = readFollowed();
    return [...games.values()].map((g) => {
      const track = followedTrack(g, followed);
      const run = running.get(g.id);
      const last = lastRuns.get(g.id);
      return {
        id: g.id, name: title(g, track), track,
        tracks: [...g.tracks].map(([name, builds]) => ({ name, builds: builds.map(({ build, valid, problem, notes }) => ({ build, valid, ...(problem ? { problem } : {}), ...(notes ? { notes } : {}) })) })),
        ...(run ? { running: { track: run.track, build: run.build, startedAt: run.startedAt } } : {}),
        ...(last ? { lastRun: last } : {}),
      };
    });
  };
  /** Library entries: one per game that has something to play on the track this device follows. */
  const installed = (): Array<{ appId: string; name: string; installDir: string; store: 'manual' }> => {
    const followed = readFollowed();
    return [...games.values()].flatMap((g) => {
      const track = followedTrack(g, followed);
      const b = newest(g, track);
      return b ? [{ appId: `${PUSHED_APP_ID_PREFIX}${g.id}`, name: `${b.manifest!.name} (${track})`, installDir: join(b.dir, 'files'), store: 'manual' as const }] : [];
    });
  };
  const announce = (): void => {
    const next = JSON.stringify(list());
    if (next === shown) return;
    shown = next;
    deps.onChanged();
    const library = JSON.stringify(installed());
    if (library === shownLibrary) return;
    shownLibrary = library;
    deps.onLibraryChanged();
  };

  const scan = (): void => {
    adopt();
    try {
      fs.mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(deps.dir, 0o700);
    } catch { games = new Map(); announce(); return; }
    const next = new Map<string, FoundGame>();
    for (const id of names(deps.dir, GAME_ID_RE)) {
      const tracks = new Map<string, FoundBuild[]>();
      for (const track of names(join(deps.dir, id), TRACK_RE)) {
        const trackDir = join(deps.dir, id, track);
        const builds = names(trackDir, BUILD_RE).reverse().map(b => readBuild(join(trackDir, b), b));
        // Broken builds don't count towards the ones kept, so a bad push can't push out a good build.
        const keep = new Set([...builds.filter(b => b.valid).slice(0, KEEP_BUILDS), ...builds.filter(b => !b.valid).slice(0, 1)]);
        const run = running.get(id);
        const kept = builds.filter((b) => {
          if (keep.has(b) || (run?.track === track && run.build === b.build)) return true;
          try { fs.rmSync(b.dir, { recursive: true, force: true }); return false; } catch { return true; }
        });
        if (kept.length) tracks.set(track, kept);
      }
      if (tracks.size) next.set(id, { id, tracks });
    }
    games = next;
    announce();
  };

  const no = (error: string): { ok: false; error: string } => ({ ok: false, error });

  /** Asks the game to close and ends it after a few seconds if it doesn't. Answers once it is over. */
  const stop = async (id: unknown): Promise<DeveloperAccessResult> => {
    const run = typeof id === 'string' ? running.get(id) : undefined;
    if (!run) return no("That game isn't running.");
    try { deps.killGroup(run.pid, 'SIGTERM'); } catch { /* settled below: it may have just ended */ }
    const killAfter = deps.killAfterMs ?? KILL_AFTER_MS;
    const gaveUp = new Promise<'gave-up'>((resolve) => {
      deps.setTimeout(() => {
        if (running.get(id as string) !== run) return;
        try { deps.killGroup(run.pid, 'SIGKILL'); } catch { /* it just ended */ }
        settle(id as string, run);
        deps.setTimeout(() => resolve('gave-up'), 2_000);
      }, killAfter);
    });
    return (await Promise.race([run.ended, gaveUp])) === 'gave-up' ? no("The game didn't close.") : { ok: true };
  };

  return {
    dir: deps.dir,
    scan,
    list,
    installed,
    follow(id: unknown, track: unknown): DeveloperAccessResult {
      const g = typeof id === 'string' ? games.get(id) : undefined;
      if (!g || typeof track !== 'string' || !g.tracks.has(track)) return no('That track has no builds.');
      const next = { ...readFollowed(), [g.id]: track };
      try { fs.writeFileSync(followedPath, JSON.stringify(next), { mode: 0o600 }); } catch { return no("Couldn't save the track."); }
      announce();
      return { ok: true };
    },
    /** Starts the newest working build of the followed track, or of `track` without changing what is followed.
     *  With `build`, exactly that build or nothing: a test must never quietly run an older one. */
    async play(id: unknown, track?: unknown, build?: unknown): Promise<{ ok: true; track: string; build: string } | { ok: false; error: string }> {
      scan();
      const g = typeof id === 'string' ? games.get(id) : undefined;
      if (!g) return no('That game is not on this device.');
      if (running.has(g.id) || starting.has(g.id)) return no('That game is already running.');
      if (track !== undefined && (typeof track !== 'string' || !g.tracks.has(track))) return no('That track has no builds.');
      const from = (track as string | undefined) ?? followedTrack(g, readFollowed());
      const b = build === undefined ? newest(g, from) : g.tracks.get(from)?.find(x => x.build === build);
      if (build !== undefined && !b) return no('That build is not on this device.');
      if (b?.problem) return no(b.problem);
      if (!b?.manifest || !b.execPath) return no(g.tracks.get(from)?.[0]?.problem ?? 'That track has no builds.');
      const { execPath, manifest } = b;
      starting.add(g.id);
      try {
        // A build pushed from Windows arrives without the executable bit.
        try { fs.chmodSync(execPath, 0o700); } catch { return no("Couldn't make the game runnable."); }
        let logFd: number;
        try { logFd = fs.openSync(join(b.dir, RUN_LOG_NAME), 'w', 0o600); } catch { return no("Couldn't make the game's log file."); }
        let child: GameChild;
        const startedAt = deps.now();
        try {
          child = deps.spawn(execPath, manifest.args, { cwd: deps.dirname(execPath), logFd, run: [g.id, from, b.build, startedAt].join('/') });
        } catch { return no("Couldn't start the game."); } finally { try { fs.closeSync(logFd); } catch { /* the child has its own copy */ } }
        return await new Promise((resolve) => {
          child.once('error', (e) => {
            deps.log(`[developer] pushed game failed to start: ${e.message}`);
            resolve(no("Couldn't start the game."));
          });
          child.once('spawn', () => {
            running.set(g.id, newRun({ pid: child.pid!, child: true, track: from, build: b.build, startedAt }));
            lastRuns.delete(g.id);
            try { fs.writeFileSync(join(b.dir, RUN_NAME), `${child.pid} ${startedAt}`, { mode: 0o600 }); } catch { /* only a restarted Loadkit needs it */ }
            child.unref();
            announce();
            resolve({ ok: true, track: from, build: b.build });
          });
          child.once('exit', (code, signal) => {
            const run = running.get(g.id);
            if (!run || run.pid !== child.pid) return;
            run.exit = { code, signal };
            settle(g.id, run);
          });
        });
      } finally { starting.delete(g.id); }
    },
    stop,
    /** The tool was turned off: nothing pushed keeps running. */
    async stopAll(): Promise<void> { await Promise.all([...running.keys()].map(id => stop(id))); },
    /** The end of what the game printed on its current or last run. */
    runLog(id: unknown): { ok: true; track: string; build: string; text: string } | { ok: false; error: string } {
      const run = typeof id === 'string' ? running.get(id) ?? lastRuns.get(id) : undefined;
      if (!run) return no("That game hasn't run since Loadkit started.");
      try { return { ok: true, track: run.track, build: run.build, text: fs.readTail(join(deps.dir, id as string, run.track, run.build, RUN_LOG_NAME), LOG_TAIL_BYTES) }; } catch { return no("Couldn't read the game's log."); }
    },
    /** Deletes every build of one game. Only a game the last scan saw is accepted. */
    remove(id: unknown): DeveloperAccessResult {
      if (typeof id !== 'string' || !games.has(id)) return no('That game is not on this device.');
      if (running.has(id) || starting.has(id)) return no('Close the game first.');
      try { fs.rmSync(join(deps.dir, id), { recursive: true, force: true }); } catch { return no("Couldn't remove that game."); }
      lastRuns.delete(id);
      scan();
      return { ok: true };
    },
    /** The tool was turned off: the games leave the library. The files stay. */
    clear(): void { games = new Map(); announce(); },
  };
}
export type PushedGames = ReturnType<typeof createPushedGames>;
