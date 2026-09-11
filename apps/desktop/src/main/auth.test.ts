import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from './auth';

function jsonRes(body: unknown, init: { status?: number; token?: string } = {}) {
  const headers = new Headers();
  if (init.token) headers.set('set-auth-token', init.token);
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

function tokenStore() {
  let tok: string | null = null;
  return { readToken: () => tok, writeToken: (t: string) => void (tok = t), clearToken: () => void (tok = null), peek: () => tok };
}

describe('native authentication origin', () => {
  it.each(['signIn', 'signUp', 'signOut'] as const)('%s sends the API origin on its POST', async (action) => {
    const store = tokenStore();
    store.writeToken('existing-token');
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes({}));
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://auth.example.test:8443/loadkit' });

    if (action === 'signOut') await svc.signOut();
    else await svc[action]('test@example.invalid', 'test-password');

    const request = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(request.method).toBe('POST');
    expect(new Headers(request.headers).get('origin')).toBe('https://auth.example.test:8443');
  });
});

describe('createAuthService.signIn', () => {
  it('stores the set-auth-token header and returns the session on success', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes({ user: { id: 'u1', email: 'a@b.com', name: 'A' } }, { token: 'tok123' }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    const res = await svc.signIn('a@b.com', 'pw');
    expect(res).toEqual({ ok: true, session: { userId: 'u1', email: 'a@b.com', name: 'A' } });
    expect(store.peek()).toBe('tok123');
    expect(fetchImpl).toHaveBeenCalledWith('https://x/auth/sign-in/email', expect.objectContaining({ method: 'POST' }));
  });

  it('returns ok:false and stores no token on bad credentials', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes({ message: 'Invalid' }, { status: 401 }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    const res = await svc.signIn('a@b.com', 'bad');
    expect(res.ok).toBe(false);
    expect(store.peek()).toBeNull();
  });

  it('returns ok:false (never throws) when the network throws', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    const res = await svc.signIn('a@b.com', 'pw');
    expect(res.ok).toBe(false);
  });
});

describe('createAuthService.getSession', () => {
  it('returns null when there is no stored token (no network call)', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn();
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns the session for a valid token via Authorization: Bearer', async () => {
    const store = tokenStore(); store.writeToken('tok123');
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes({ user: { id: 'u1', email: 'a@b.com' } }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toEqual({ userId: 'u1', email: 'a@b.com' });
    expect(fetchImpl).toHaveBeenCalledWith('https://x/auth/get-session', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer tok123' }),
    }));
  });

  it('clears the token and returns null when the session is rejected', async () => {
    const store = tokenStore(); store.writeToken('stale');
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes(null, { status: 401 }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toBeNull();
    expect(store.peek()).toBeNull();
  });

  it('clears the token when a reached 200 has no user (expired session)', async () => {
    const store = tokenStore(); store.writeToken('stale');
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes(null, { status: 200 }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toBeNull();
    expect(store.peek()).toBeNull();
  });

  it('keeps the token on a network error (not an invalid-token signal)', async () => {
    const store = tokenStore(); store.writeToken('tok');
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toBeNull();
    expect(store.peek()).toBe('tok');
  });
});

describe('createAuthService.signOut', () => {
  it('does not restore a sign-in response that arrived after sign-out', async () => {
    const store = tokenStore();
    let resolve!: (v: Response) => void;
    const pending = new Promise<Response>(r => { resolve = r; });
    const svc = createAuthService({ ...store, fetchImpl: vi.fn().mockReturnValue(pending), base: 'https://x' });
    const signIn = svc.signIn('a@b.com', 'pw');
    await svc.signOut();
    resolve(jsonRes({ user: { id: 'u1', email: 'a@b.com' } }, { token: 'late-token' }));
    expect((await signIn).ok).toBe(false);
    expect(store.peek()).toBeNull();
  });

  it('does not let an old rejected session clear a newer account token', async () => {
    const store = tokenStore(); store.writeToken('old');
    let resolve!: (v: Response) => void;
    const pending = new Promise<Response>(r => { resolve = r; });
    const svc = createAuthService({ ...store, fetchImpl: vi.fn().mockReturnValue(pending), base: 'https://x' });
    const read = svc.getSession();
    store.writeToken('new');
    resolve(jsonRes(null, { status: 401 }));
    expect(await read).toBeNull();
    expect(store.peek()).toBe('new');
  });

  it('clears the stored token', async () => {
    const store = tokenStore(); store.writeToken('tok');
    const svc = createAuthService({ ...store, fetchImpl: (async () => jsonRes({})) as unknown as typeof fetch, base: 'https://x' });
    await svc.signOut();
    expect(store.peek()).toBeNull();
  });
});
