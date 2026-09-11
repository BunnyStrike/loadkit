import type { AuthResult, Session } from '../shared/types';

export interface AuthDeps {
  readToken(): string | null;
  writeToken(t: string): void;
  clearToken(): void;
  fetchImpl?: typeof fetch;
  base?: string;
}

export interface AuthService {
  signIn(email: string, password: string): Promise<AuthResult>;
  signUp(email: string, password: string, name?: string): Promise<AuthResult>;
  signOut(): Promise<void>;
  getSession(): Promise<Session | null>;
  getToken(): string | null;
}

const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const TIMEOUT_MS = 8000;

type UserBody = { user?: { id?: string; email?: string; name?: string | null } | null };

function toSession(body: UserBody): Session | null {
  const u = body?.user;
  if (!u?.id || !u.email) return null;
  return { userId: u.id, email: u.email, ...(u.name ? { name: u.name } : {}) };
}

export function createAuthService(deps: AuthDeps): AuthService {
  const doFetch = deps.fetchImpl ?? fetch;
  const base = deps.base ?? DEFAULT_BASE;
  // Main-process fetch has no browser origin. Better Auth requires its trusted
  // API origin on credential POSTs; keep server-side origin/CSRF checks enabled.
  const origin = new URL(base).origin;
  let revision = 0;

  async function credential(path: string, payload: Record<string, unknown>): Promise<AuthResult> {
    const attempt = ++revision;
    try {
      const res = await doFetch(`${base}/auth/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        return { ok: false, error: msg || `authentication failed (${res.status})` };
      }
      const token = res.headers.get('set-auth-token');
      const session = toSession((await res.json().catch(() => ({}))) as UserBody);
      if (attempt !== revision) return { ok: false, error: 'Sign-in was cancelled.' };
      if (!token || !session) return { ok: false, error: 'malformed auth response' };
      deps.writeToken(token);
      return { ok: true, session };
    } catch {
      return { ok: false, error: 'network error' };
    }
  }

  return {
    signIn: (email, password) => credential('sign-in/email', { email, password }),
    signUp: (email, password, name) => credential('sign-up/email', { email, password, name: name ?? email }),
    async signOut() {
      revision++;
      const token = deps.readToken();
      deps.clearToken();
      if (!token) return;
      // Best-effort server revoke; local token is already gone regardless.
      try {
        await doFetch(`${base}/auth/sign-out`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, origin },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        /* ignore */
      }
    },
    async getSession() {
      const token = deps.readToken();
      const attempt = revision;
      if (!token) return null;
      try {
        const res = await doFetch(`${base}/auth/get-session`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        // 5xx is a transient server error — report no session but KEEP the token.
        if (res.status >= 500) return null;
        // Any other reached response is authoritative. better-auth returns 200 + null
        // body for an invalid/expired token (not 401), so derive the session and, if
        // there is none, clear the dead token.
        const session = res.ok ? toSession((await res.json().catch(() => ({}))) as UserBody) : null;
        if (attempt !== revision || deps.readToken() !== token) return null;
        if (!session) deps.clearToken();
        return session;
      } catch {
        // Network error ≠ invalid token: keep it, just report no session right now.
        return null;
      }
    },
    getToken: () => deps.readToken(),
  };
}
