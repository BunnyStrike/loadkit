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

  it('carries emailVerified only when the server sends a boolean, and points accountUrl at the API origin', async () => {
    const store = tokenStore(); store.writeToken('tok123');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com', emailVerified: false } }))
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com', emailVerified: 'yes' } }));
    const svc = createAuthService({ ...store, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getSession()).toEqual({ userId: 'u1', email: 'a@b.com', emailVerified: false });
    expect(await svc.getSession()).toEqual({ userId: 'u1', email: 'a@b.com' });
    expect(svc.accountUrl()).toBe('https://x/account');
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

describe('createAuthService device login', () => {
  const start = { device_code: 'dev-secret', user_code: 'WDJBMJHT', verification_uri: 'https://x/device',
    verification_uri_complete: 'https://x/device?user_code=WDJBMJHT', expires_in: 600, interval: 5 };
  const err = (error: string) => jsonRes({ error }, { status: 400 });

  it('starts a code as loadkit-desktop and never exposes the device_code', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes(start));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    const res = await svc.startDeviceLogin();
    expect(res).toMatchObject({ userCode: 'WDJBMJHT', verificationUriComplete: start.verification_uri_complete, interval: 5 });
    expect(JSON.stringify(res)).not.toContain('dev-secret');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://x/auth/device/code');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ client_id: 'loadkit-desktop' });
  });

  it('returns null when the code cannot be started', async () => {
    const svc = createAuthService({ ...tokenStore(), fetchImpl: vi.fn().mockRejectedValue(new Error('offline')), base: 'https://x' });
    expect(await svc.startDeviceLogin()).toBeNull();
  });

  it.each([
    ['authorization_pending', { status: 'pending', interval: 5 }],
    ['slow_down', { status: 'pending', interval: 10 }],
    ['access_denied', { status: 'denied' }],
    ['expired_token', { status: 'expired' }],
    ['invalid_grant', { status: 'expired' }],
  ])('maps %s', async (code, expected) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonRes(start)).mockResolvedValueOnce(err(code));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual(expected);
  });

  it('polls with the device_code and on approval stores the token and returns the session', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start))
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok-phone', token_type: 'Bearer', expires_in: 1000, scope: '' }))
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com' } }));
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'approved', session: { userId: 'u1', email: 'a@b.com' } });
    expect(store.peek()).toBe('tok-phone');
    const [url, init] = fetchImpl.mock.calls[1];
    expect(url).toBe('https://x/auth/device/token');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'dev-secret', client_id: 'loadkit-desktop' });
    expect(new Headers((init as RequestInit).headers).get('origin')).toBe('https://x');
  });

  it('reports expired when polling with nothing started or after cancel', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonRes(start));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'expired' });
    await svc.startDeviceLogin();
    svc.cancelDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'expired' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports error (not expired) on a network failure so the renderer can retry', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonRes(start)).mockRejectedValueOnce(new Error('offline'));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'error' });
  });

  it('drops a superseded start if cancelled before its response arrives', async () => {
    let releaseA!: (r: Response) => void;
    const fetchImpl = vi.fn().mockImplementationOnce(() => new Promise<Response>((r) => { releaseA = r; }));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    const startingA = svc.startDeviceLogin();
    svc.cancelDeviceLogin();
    releaseA(jsonRes(start));
    expect(await startingA).toBeNull();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'expired' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('drops a superseded start if a later start resolves first', async () => {
    let releaseA!: (r: Response) => void;
    const startB = { ...start, device_code: 'dev-secret-b', user_code: 'ZZZZZZZZ' };
    const fetchImpl = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((r) => { releaseA = r; }))
      .mockResolvedValueOnce(jsonRes(startB))
      .mockResolvedValueOnce(jsonRes({ error: 'authorization_pending' }));
    const svc = createAuthService({ ...tokenStore(), fetchImpl, base: 'https://x' });
    const startingA = svc.startDeviceLogin();
    const resB = await svc.startDeviceLogin();
    expect(resB).toMatchObject({ userCode: 'ZZZZZZZZ' });
    releaseA(jsonRes(start));
    expect(await startingA).toBeNull();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'pending', interval: 5 });
    const [, tokenInit] = fetchImpl.mock.calls[2];
    expect(JSON.parse((tokenInit as RequestInit).body as string)).toMatchObject({ device_code: 'dev-secret-b' });
  });

  it('drops a stale approval if the user signed in with a password meanwhile', async () => {
    const store = tokenStore();
    let release!: (r: Response) => void;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start))
      .mockImplementationOnce(() => new Promise<Response>((r) => { release = r; }))
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u2', email: 'pw@b.com' } }, { token: 'tok-pw' }));
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    const polling = svc.pollDeviceLogin();
    await svc.signIn('pw@b.com', 'pw');
    release(jsonRes({ access_token: 'tok-phone' }));
    expect(await polling).toEqual({ status: 'expired' });
    expect(store.peek()).toBe('tok-pw');
  });

  it('survives a FAILED password attempt: the next poll still sends the same device_code and can be approved', async () => {
    const store = tokenStore();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start)) // startDeviceLogin
      .mockResolvedValueOnce(err('authorization_pending')) // first poll: still pending
      .mockResolvedValueOnce(jsonRes({ message: 'Invalid' }, { status: 401 })) // failed signIn
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok-phone' })) // second poll: approved
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com' } })); // getSession
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'pending', interval: 5 });

    const signInResult = await svc.signIn('a@b.com', 'wrong-password');
    expect(signInResult.ok).toBe(false);

    expect(await svc.pollDeviceLogin()).toEqual({ status: 'approved', session: { userId: 'u1', email: 'a@b.com' } });
    expect(store.peek()).toBe('tok-phone');
    const [, tokenInit] = fetchImpl.mock.calls[3];
    expect(JSON.parse((tokenInit as RequestInit).body as string)).toMatchObject({ device_code: 'dev-secret' });
  });

  it('honours an approval that lands while a password attempt is in flight but FAILS', async () => {
    const store = tokenStore();
    let releasePoll!: (r: Response) => void;
    let releaseSignIn!: (r: Response) => void;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start)) // startDeviceLogin
      .mockImplementationOnce(() => new Promise<Response>((r) => { releasePoll = r; })) // poll (in flight)
      .mockImplementationOnce(() => new Promise<Response>((r) => { releaseSignIn = r; })) // signIn (in flight)
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com' } })); // getSession
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    const polling = svc.pollDeviceLogin();
    const signingIn = svc.signIn('a@b.com', 'wrong-password');

    // The failed password attempt resolves first...
    releaseSignIn(jsonRes({ message: 'Invalid' }, { status: 401 }));
    expect((await signingIn).ok).toBe(false);
    // ...but it must NOT invalidate the poll that resolves after it.
    releasePoll(jsonRes({ access_token: 'tok-phone' }));

    expect(await polling).toEqual({ status: 'approved', session: { userId: 'u1', email: 'a@b.com' } });
    expect(store.peek()).toBe('tok-phone');
  });

  it('cancelling during an in-flight poll reports expired and writes no token', async () => {
    const store = tokenStore();
    let releasePoll!: (r: Response) => void;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start)) // startDeviceLogin
      .mockImplementationOnce(() => new Promise<Response>((r) => { releasePoll = r; })); // poll (in flight)
    const svc = createAuthService({ ...store, fetchImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    const polling = svc.pollDeviceLogin();
    svc.cancelDeviceLogin();
    releasePoll(jsonRes({ access_token: 'tok-phone' }));
    expect(await polling).toEqual({ status: 'expired' });
    expect(store.peek()).toBeNull();
  });

  it('retries getSession a few times after approval before reporting the session', async () => {
    const store = tokenStore();
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    // getSession misses via a network error (not a reached-empty-session 200) so it keeps the
    // just-written token between retries instead of clearing it — see getSession's own "network
    // error ≠ invalid token" comment.
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start)) // startDeviceLogin
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok-phone' })) // poll: approved
      .mockRejectedValueOnce(new Error('offline')) // getSession attempt 1: miss
      .mockRejectedValueOnce(new Error('offline')) // getSession attempt 2: miss
      .mockResolvedValueOnce(jsonRes({ user: { id: 'u1', email: 'a@b.com' } })); // getSession attempt 3: hit
    const svc = createAuthService({ ...store, fetchImpl, sleepImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'approved', session: { userId: 'u1', email: 'a@b.com' } });
    expect(store.peek()).toBe('tok-phone');
    expect(sleepImpl).toHaveBeenCalledTimes(2);
  });

  it('reports unconfirmed (not error) when getSession never confirms the stored token, and keeps the token', async () => {
    const store = tokenStore();
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonRes(start)) // startDeviceLogin
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok-phone' })) // poll: approved
      .mockRejectedValueOnce(new Error('offline')) // getSession attempt 1: miss
      .mockRejectedValueOnce(new Error('offline')) // getSession attempt 2: miss
      .mockRejectedValueOnce(new Error('offline')); // getSession attempt 3: miss
    const svc = createAuthService({ ...store, fetchImpl, sleepImpl, base: 'https://x' });
    await svc.startDeviceLogin();
    expect(await svc.pollDeviceLogin()).toEqual({ status: 'unconfirmed' });
    expect(store.peek()).toBe('tok-phone');
    expect(sleepImpl).toHaveBeenCalledTimes(2);
  });
});
