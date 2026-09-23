import type { AuthResult, DeviceLoginPoll, DeviceLoginStart, Session } from '../shared/types';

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
  startDeviceLogin(): Promise<DeviceLoginStart | null>;
  pollDeviceLogin(): Promise<DeviceLoginPoll>;
  cancelDeviceLogin(): void;
}

const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const TIMEOUT_MS = 8000;
const DEVICE_CLIENT_ID = 'loadkit-desktop';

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
  // RFC 8628 "sign in with your phone". The device_code is a bearer secret for the
  // pending sign-in, so it stays here in main; the renderer only sees the user code + QR URL.
  let device: { code: string; interval: number } | null = null;
  // Guards startDeviceLogin against being superseded by a cancel or a later start while its
  // own fetch is still in flight (e.g. Login unmount->cancel->remount->start while the first
  // start's response hasn't landed yet) — without this, a late-resolving start could overwrite
  // a newer `device` with a stale one, or resurrect a code the caller already cancelled.
  let deviceAttempt = 0;

  async function credential(path: string, payload: Record<string, unknown>): Promise<AuthResult> {
    const attempt = ++revision;
    device = null;
    deviceAttempt++;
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

  async function getSession(): Promise<Session | null> {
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
  }

  return {
    signIn: (email, password) => credential('sign-in/email', { email, password }),
    signUp: (email, password, name) => credential('sign-up/email', { email, password, name: name ?? email }),
    async signOut() {
      revision++;
      device = null;
      deviceAttempt++;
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
    getSession,
    getToken: () => deps.readToken(),
    async startDeviceLogin() {
      const mine = ++deviceAttempt;
      try {
        const res = await doFetch(`${base}/auth/device/code`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ client_id: DEVICE_CLIENT_ID }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const b = (await res.json()) as {
          device_code?: string; user_code?: string; verification_uri_complete?: string; expires_in?: number; interval?: number;
        };
        if (!b.device_code || !b.user_code || !b.verification_uri_complete || !b.expires_in) return null;
        // A cancel or a newer startDeviceLogin happened while this fetch was in flight —
        // don't resurrect a cancelled/stale code over whatever is current now.
        if (mine !== deviceAttempt) return null;
        device = { code: b.device_code, interval: b.interval ?? 5 };
        return {
          userCode: b.user_code,
          verificationUriComplete: b.verification_uri_complete,
          expiresAt: new Date(Date.now() + b.expires_in * 1000).toISOString(),
          interval: device.interval,
        };
      } catch {
        return null;
      }
    },
    async pollDeviceLogin(): Promise<DeviceLoginPoll> {
      const pending = device;
      if (!pending) return { status: 'expired' };
      const attempt = revision;
      try {
        const res = await doFetch(`${base}/auth/device/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pending.code, client_id: DEVICE_CLIENT_ID,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const b = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
        // A password sign-in/out (which bumps revision) or a cancel happened while we waited.
        if (attempt !== revision || device !== pending) return { status: 'expired' };
        if (res.ok && b.access_token) {
          device = null;
          deps.writeToken(b.access_token);
          const session = await getSession();
          return session ? { status: 'approved', session } : { status: 'error' };
        }
        switch (b.error) {
          case 'authorization_pending': return { status: 'pending', interval: pending.interval };
          case 'slow_down': pending.interval += 5; return { status: 'pending', interval: pending.interval };
          case 'access_denied': device = null; return { status: 'denied' };
          case 'expired_token': case 'invalid_grant': device = null; return { status: 'expired' };
          default: return { status: 'error' };
        }
      } catch {
        return { status: 'error' };
      }
    },
    cancelDeviceLogin() { device = null; deviceAttempt++; },
  };
}
