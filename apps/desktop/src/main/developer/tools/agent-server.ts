import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http';
import { AGENT_ROUTES, type AgentRoute, type NavIntent } from '../../../shared/types';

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
  input(intent: NavIntent): boolean;
  navigate(route: AgentRoute): boolean;
  press(testId: string): Promise<boolean>;
  screenshot(): Promise<Buffer | null>;
}

export interface AgentFs {
  mkdirSync(p: string, o: { recursive: true; mode: number }): unknown;
  chmodSync(p: string, mode: number): void;
  lstatSync(p: string): { isDirectory(): boolean; isSocket(): boolean; isSymbolicLink(): boolean; uid: number; mode: number };
  writeFileSync(p: string, data: string, o: { mode: number }): void;
  rmSync(p: string, o?: { force?: boolean }): void;
}

export interface AgentServerDeps {
  /** $XDG_RUNTIME_DIR: a per-user tmpfs that only this user can enter. Undefined means no agent. */
  runtimeDir: string | undefined;
  uid: number;
  fs: AgentFs;
  join: (...p: string[]) => string;
  createServer: (listener: RequestListener) => Server;
  randomToken: () => string;
  ui: AgentUi;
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
  let token = '';
  let error: string | undefined;
  let lastUsedAt: number | undefined;
  const dir = deps.runtimeDir ? deps.join(deps.runtimeDir, 'loadkit') : undefined;
  const socketPath = dir ? deps.join(dir, 'agent.sock') : undefined;
  const tokenPath = dir ? deps.join(dir, 'agent.token') : undefined;

  const writeToken = (): void => {
    token = deps.randomToken();
    deps.fs.writeFileSync(tokenPath!, `${token}\n`, { mode: 0o600 });
    deps.fs.chmodSync(tokenPath!, 0o600);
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

  const removeStaleSocket = (): void => {
    try {
      const st = deps.fs.lstatSync(socketPath!);
      if (st.isSocket()) deps.fs.rmSync(socketPath!, { force: true });
    } catch { /* nothing there */ }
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
            send(res, deps.ui.input(intent as NavIntent) ? 200 : 503, { ok: true });
            return;
          }
          case 'POST /v1/navigate': {
            const b = await body(req, res);
            if (b === undefined) return;
            const to = b?.['route'];
            if (typeof to !== 'string' || !(AGENT_ROUTES as readonly string[]).includes(to)) { send(res, 400, { error: 'Unknown route', routes: AGENT_ROUTES }); return; }
            send(res, deps.ui.navigate(to as AgentRoute) ? 200 : 503, { ok: true });
            return;
          }
          case 'POST /v1/press': {
            const b = await body(req, res);
            if (b === undefined) return;
            const id = b?.['testId'];
            if (typeof id !== 'string' || !TEST_ID_RE.test(id)) { send(res, 400, { error: 'Invalid testId' }); return; }
            const pressed = await deps.ui.press(id);
            send(res, pressed ? 200 : 404, pressed ? { ok: true } : { error: 'Nothing with that testId is on screen' });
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
      if (server) return;
      error = prepareDir() ?? undefined;
      if (error) { deps.onChanged(); return; }
      try { writeToken(); } catch { error = "Couldn't write the agent token."; deps.onChanged(); return; }
      removeStaleSocket();
      const s = deps.createServer(handle);
      await new Promise<void>((resolve) => {
        s.once('error', (e: NodeJS.ErrnoException) => {
          error = e.code === 'EADDRINUSE' ? 'Another Loadkit agent is already running.' : "Couldn't start the agent.";
          deps.log(`[developer] agent socket failed: ${e.code ?? e.message}`);
          resolve();
        });
        s.listen(socketPath!, () => {
          try { deps.fs.chmodSync(socketPath!, 0o600); } catch { /* the 0700 folder still guards it */ }
          server = s;
          resolve();
        });
      });
      deps.onChanged();
    },
    async stop(): Promise<void> {
      const s = server;
      server = undefined;
      if (s) await new Promise<void>(r => s.close(() => r()));
      if (socketPath) removeStaleSocket();
      if (tokenPath) { try { deps.fs.rmSync(tokenPath, { force: true }); } catch { /* gone */ } }
      token = '';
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
