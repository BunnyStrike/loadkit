import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http';
import { AGENT_ROUTES, type AgentRoute, type NavIntent } from '../../../shared/types';

const HELD = { error: 'A game has the controller right now' };
const NO_WINDOW = { error: "The Loadkit window isn't ready" };

/** Every intent the agent may send: the same ones a controller produces. */
export const AGENT_INTENTS: readonly NavIntent[] = [
  'up', 'down', 'left', 'right', 'scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight',
  'pageUp', 'pageDown', 'confirm', 'back', 'altAction', 'tabPrev', 'tabNext', 'menu', 'search',
];
/** A data-testid the agent may press. Letters, digits and a few separators only. */
export const TEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,79}$/;
const BODY_LIMIT = 4096;

export type AgentState = { route: string | null; focused: { testId?: string; text: string } | null; title: string; text: string };

/** What the agent can see and do, all inside Loadkit's own window. */
export interface AgentUi {
  state(): Promise<AgentState | null>;
  /** 'held' while a game has the controller: the agent gets no more than a pad would. */
  input(intent: NavIntent): Promise<'ok' | 'held' | 'no-window'>;
  navigate(route: AgentRoute): boolean;
  press(testId: string): Promise<'ok' | 'held' | 'no-window' | 'missing'>;
  screenshot(): Promise<Buffer | null>;
}

type AgentAnswer = { ok: true } | { ok: false; error: string };
/** Pushed games (LOAD-181). Each call also needs the Push builds switch, checked behind this. */
export interface AgentGames {
  list(): AgentAnswer;
  play(id: unknown, track?: unknown, build?: unknown): Promise<AgentAnswer>;
  stop(id: unknown): Promise<AgentAnswer>;
  log(id: unknown): AgentAnswer;
}

export interface AgentFs {
  mkdirSync(p: string, o: { recursive: true; mode: number }): unknown;
  chmodSync(p: string, mode: number): void;
  lstatSync(p: string): { isDirectory(): boolean; isSocket(): boolean; isSymbolicLink(): boolean; uid: number; mode: number; ino: number };
  writeFileSync(p: string, data: string, o: { mode: number; flag: string }): void;
  renameSync(from: string, to: string): void;
  rmSync(p: string, o?: { force?: boolean }): void;
  readdirSync(p: string): string[];
  symlinkSync(target: string, p: string): void;
  readlinkSync(p: string): string;
}

export interface AgentServerDeps {
  /** $XDG_RUNTIME_DIR: a per-user tmpfs that only this user can enter. Undefined means no agent. */
  runtimeDir: string | undefined;
  uid: number;
  /** This process. Each Loadkit listens on its own agent-<pid>.sock; agent.sock links to the newest. */
  pid: number;
  /** Whether a process is still running (for clearing sockets left by a crash). */
  alive: (pid: number) => boolean;
  fs: AgentFs;
  join: (...p: string[]) => string;
  createServer: (listener: RequestListener) => Server;
  randomToken: () => string;
  ui: AgentUi;
  games: AgentGames;
  logs: () => string[];
  now: () => number;
  /** Called whenever listening, the token or the last use changes. */
  onChanged: () => void;
  log: (m: string) => void;
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();
/** Constant-time: both sides are hashed first so the lengths always match. */
export function tokenMatches(given: string | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

/** A refusal is a 409 with the reason a person would see. */
const answer = (res: ServerResponse, r: AgentAnswer): void => send(res, r.ok ? 200 : 409, r);

const TOO_LARGE = Symbol('too large');
function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null | typeof TOO_LARGE> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let done = false;
    const finish = (v: Record<string, unknown> | null | typeof TOO_LARGE): void => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      // Stop reading; the handler answers 413 and closes the connection.
      if (size > BODY_LIMIT) { req.pause(); finish(TOO_LARGE); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        finish(v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
      } catch { finish(null); }
    });
    req.on('error', () => finish(null));
  });
}

/** The agent tool: a small HTTP API on a unix socket in the user's runtime folder. It never
 *  listens on a network port. Reaching it from another machine means an SSH login first (Tailscale
 *  SSH, or the LAN key), and every request also needs the token, which changes each time the tool
 *  turns on. */
export function createAgentServer(deps: AgentServerDeps) {
  let server: Server | undefined;
  /** Bumped by every stop, so a start still waiting to listen knows it was cancelled. */
  let generation = 0;
  let starting: Promise<void> | undefined;
  /** The inode of the socket this instance made: another Loadkit's socket at the same path is left alone. */
  let tokenIno: number | undefined;
  let token = '';
  let error: string | undefined;
  let lastUsedAt: number | undefined;
  const dir = deps.runtimeDir ? deps.join(deps.runtimeDir, 'loadkit') : undefined;
  /** The stable path clients use: a link to whichever Loadkit started its agent last. */
  const socketPath = dir ? deps.join(dir, 'agent.sock') : undefined;
  const ownName = `agent-${deps.pid}.sock`;
  const ownSocket = dir ? deps.join(dir, ownName) : undefined;
  const tokenPath = dir ? deps.join(dir, 'agent.token') : undefined;

  /** A fresh file, never following a link, renamed into place so a reader sees the old or the new token whole. */
  const writeToken = (): void => {
    const next = deps.randomToken();
    const tmp = `${tokenPath!}.${generation}.tmp`;
    try { deps.fs.rmSync(tmp, { force: true }); } catch { /* none */ }
    deps.fs.writeFileSync(tmp, `${next}\n`, { mode: 0o600, flag: 'wx' });
    deps.fs.renameSync(tmp, tokenPath!);
    try { tokenIno = deps.fs.lstatSync(tokenPath!).ino; } catch { tokenIno = undefined; }
    token = next;
  };

  /** The folder must be ours, a real folder and closed to everyone else before anything goes in it. */
  const prepareDir = (): string | null => {
    if (!dir || !deps.runtimeDir) return 'There is no runtime folder for this user, so the agent can\'t start.';
    try {
      deps.fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = deps.fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== deps.uid) return 'The agent folder isn\'t safe to use.';
      deps.fs.chmodSync(dir, 0o700);
      return null;
    } catch {
      return "Couldn't make the agent folder.";
    }
  };

  /** Before listening: sockets left by a Loadkit that is no longer running (or by an earlier run
   *  with this pid) are cleared. A running Loadkit's socket is never touched. */
  const removeStaleSockets = (): void => {
    let names: string[] = [];
    try { names = deps.fs.readdirSync(dir!); } catch { return; }
    for (const name of names) {
      const m = /^agent-(\d+)\.sock$/.exec(name);
      if (!m) continue;
      const pid = Number(m[1]);
      if (pid !== deps.pid && deps.alive(pid)) continue;
      const p = deps.join(dir!, name);
      try { if (deps.fs.lstatSync(p).isSocket()) deps.fs.rmSync(p, { force: true }); } catch { /* gone */ }
    }
  };
  /** Points agent.sock at this Loadkit's socket, replacing an older link (or an old plain socket) in one step. */
  const linkOwnSocket = (): void => {
    const tmp = deps.join(dir!, `.agent.sock.${deps.pid}.tmp`);
    try { deps.fs.rmSync(tmp, { force: true }); } catch { /* none */ }
    deps.fs.symlinkSync(ownName, tmp);
    deps.fs.renameSync(tmp, socketPath!);
  };
  /** On stop: the link only if it still points at us, so a build started from Run this build
   *  keeps its own; then our socket (Node usually removes it on close already). */
  const removeOwnSocket = (): void => {
    try { if (deps.fs.readlinkSync(socketPath!) === ownName) deps.fs.rmSync(socketPath!, { force: true }); } catch { /* not ours or gone */ }
    try { if (deps.fs.lstatSync(ownSocket!).isSocket()) deps.fs.rmSync(ownSocket!, { force: true }); } catch { /* gone */ }
  };

  const body = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null | undefined> => {
    const b = await readJson(req);
    if (b !== TOO_LARGE) return b;
    res.setHeader('connection', 'close');
    send(res, 413, { error: 'Request body too large' });
    res.on('finish', () => req.destroy());
    return undefined;
  };

  const handle: RequestListener = (req, res) => {
    void (async () => {
      const auth = req.headers.authorization;
      const given = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
      if (!tokenMatches(given, token)) { send(res, 401, { error: 'Missing or wrong token' }); return; }
      // The screen shows when the agent was last used; a busy agent mustn't flood it with updates.
      const at = deps.now();
      const announce = lastUsedAt === undefined || at - lastUsedAt > 30_000;
      lastUsedAt = at;
      if (announce) deps.onChanged();
      const url = new URL(req.url ?? '/', 'http://agent');
      const route = `${req.method} ${url.pathname}`;
      try {
        switch (route) {
          case 'GET /v1/state': {
            const s = await deps.ui.state();
            send(res, s ? 200 : 503, s ?? { error: 'The Loadkit window isn\'t ready' });
            return;
          }
          case 'GET /v1/logs': send(res, 200, { lines: deps.logs() }); return;
          case 'GET /v1/screenshot': {
            const png = await deps.ui.screenshot();
            if (!png) { send(res, 503, { error: 'Couldn\'t capture the window' }); return; }
            res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
            res.end(png);
            return;
          }
          case 'POST /v1/input': {
            const b = await body(req, res);
            if (b === undefined) return;
            const intent = b?.['intent'];
            if (typeof intent !== 'string' || !(AGENT_INTENTS as readonly string[]).includes(intent)) { send(res, 400, { error: 'Unknown intent', intents: AGENT_INTENTS }); return; }
            const r = await deps.ui.input(intent as NavIntent);
            if (r === 'ok') send(res, 200, { ok: true }); else send(res, r === 'held' ? 409 : 503, r === 'held' ? HELD : NO_WINDOW);
            return;
          }
          case 'POST /v1/navigate': {
            const b = await body(req, res);
            if (b === undefined) return;
            const to = b?.['route'];
            if (typeof to !== 'string' || !(AGENT_ROUTES as readonly string[]).includes(to)) { send(res, 400, { error: 'Unknown route', routes: AGENT_ROUTES }); return; }
            if (deps.ui.navigate(to as AgentRoute)) send(res, 200, { ok: true }); else send(res, 503, NO_WINDOW);
            return;
          }
          case 'POST /v1/press': {
            const b = await body(req, res);
            if (b === undefined) return;
            const id = b?.['testId'];
            if (typeof id !== 'string' || !TEST_ID_RE.test(id) || /^developer-/i.test(id) || id === 'settings-nav-developer') { send(res, 400, { error: 'Invalid testId' }); return; }
            const pressed = await deps.ui.press(id);
            if (pressed === 'ok') send(res, 200, { ok: true });
            else if (pressed === 'held') send(res, 409, HELD);
            else if (pressed === 'no-window') send(res, 503, NO_WINDOW);
            else send(res, 404, { error: 'Nothing with that testId can be pressed on screen' });
            return;
          }
          case 'GET /v1/games': answer(res, deps.games.list()); return;
          case 'GET /v1/games/log': answer(res, deps.games.log(url.searchParams.get('game'))); return;
          case 'POST /v1/games/play':
          case 'POST /v1/games/stop': {
            const b = await body(req, res);
            if (b === undefined) return;
            answer(res, url.pathname.endsWith('/play') ? await deps.games.play(b?.['game'], b?.['track'], b?.['build']) : await deps.games.stop(b?.['game']));
            return;
          }
          default: send(res, 404, { error: 'Unknown endpoint' });
        }
      } catch {
        send(res, 500, { error: 'The request failed' });
      }
    })();
  };

  return {
    async start(): Promise<void> {
      if (server || starting) return starting;
      const gen = generation;
      starting = (async () => {
        error = prepareDir() ?? undefined;
        if (error) { deps.onChanged(); return; }
        removeStaleSockets();
        try { writeToken(); } catch { error = "Couldn't write the agent token."; deps.onChanged(); return; }
        const s = deps.createServer(handle);
        // A slow or stuck client can't hold a request open for long.
        s.requestTimeout = 10_000;
        s.headersTimeout = 10_000;
        s.keepAliveTimeout = 5_000;
        await new Promise<void>((resolve) => {
          s.once('error', (e: NodeJS.ErrnoException) => {
            error = e.code === 'EADDRINUSE' ? 'Another Loadkit agent is already running.' : "Couldn't start the agent.";
            deps.log(`[developer] agent socket failed: ${e.code ?? e.message}`);
            resolve();
          });
          s.listen(ownSocket!, () => {
            try { deps.fs.chmodSync(ownSocket!, 0o600); } catch { /* the 0700 folder still guards it */ }
            let linked = true;
            try { linkOwnSocket(); } catch { linked = false; }
            if (!linked) {
              error = "Couldn't make the agent socket.";
              s.close();
              removeOwnSocket();
            } else if (gen !== generation) {
              // Turned off while starting: don't leave a socket behind.
              s.close();
              removeOwnSocket();
            } else {
              server = s;
            }
            resolve();
          });
        });
        deps.onChanged();
      })().finally(() => { starting = undefined; });
      return starting;
    },
    async stop(): Promise<void> {
      generation++;
      // Refuse every request from now on, before anything else, so a client on a kept-alive
      // connection can't go on using the old token while the server closes.
      token = '';
      const s = server;
      server = undefined;
      if (s) {
        s.closeAllConnections();
        await Promise.race([new Promise<void>(r => s.close(() => r())), new Promise<void>(r => setTimeout(r, 2000).unref?.())]);
      }
      if (starting) await starting;
      removeOwnSocket();
      if (tokenPath && tokenIno !== undefined) {
        try { if (deps.fs.lstatSync(tokenPath).ino === tokenIno) deps.fs.rmSync(tokenPath, { force: true }); } catch { /* gone */ }
        tokenIno = undefined;
      }
      error = undefined;
      deps.onChanged();
    },
    async rotate(): Promise<boolean> {
      if (!server) return false;
      try { writeToken(); } catch { return false; }
      deps.onChanged();
      return true;
    },
    state(): { listening: boolean; socketPath?: string; tokenPath?: string; error?: string; lastUsedAt?: number } {
      return {
        listening: server !== undefined,
        ...(server && socketPath ? { socketPath, tokenPath } : {}),
        ...(error ? { error } : {}),
        ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
      };
    },
  };
}
export type AgentServer = ReturnType<typeof createAgentServer>;
