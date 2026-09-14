// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createGogProvider, GogError } from './provider';
const token = { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', userId: '7', expiresAt: 999999 };
const signal = new AbortController().signal;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const release = (id: string, extra = {}) => ({ external_id: id, platform_id: 'gog', owned: true, certificate: 'fixture-cert', ...extra });

describe('GOG provider boundary', () => {
  it('exchanges a code and normalizes tokens without forwarding unknown fields', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      const u = new URL(String(url));
      expect(u.origin + u.pathname).toBe('https://auth.gog.com/token');
      expect(u.searchParams.get('code')).toBe('a&b');
      expect(options?.redirect).toBe('error');
      return json({ access_token: 'access', refresh_token: 'refresh', user_id: '7', expires_in: 3600, extra: 'private' });
    });
    const p = createGogProvider(fetcher, () => 1000);
    expect(await p.exchange('a&b', signal)).toEqual({ accessToken: 'access', refreshToken: 'refresh', userId: '7', expiresAt: 3601000 });
  });
  it('refreshes tokens but refuses a changed identity', async () => {
    const p = createGogProvider(vi.fn(async () => json({ access_token: 'new', refresh_token: 'rotated', user_id: '8', expires_in: 3600 })));
    await expect(p.refresh(token, signal)).rejects.toThrow(GogError);
  });
  it('collects owned GOG releases across pages and keeps unknown metadata visible', async () => {
    const fetcher = vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
      const u = new URL(String(input));
      if (u.hostname === 'galaxy-library.gog.com') {
        expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-access');
        return u.searchParams.has('page_token') ? json({ items: [release('2')], next_page_token: null }) : json({ items: [release('1'), release('3', { platform_id: 'steam' }), release('4', { owned: false })], next_page_token: 'page-two' });
      }
      if (u.pathname.endsWith('/1')) return json({ title: { 'en-US': 'Fixture Game' } });
      return json({}, 404);
    });
    expect(await createGogProvider(fetcher).library(token, signal)).toEqual([
      { appId: '1', name: 'Fixture Game' }, { appId: '2', name: 'GOG game 2' },
    ]);
  });
  it('does not turn a failed later page into a partial successful library', async () => {
    let page = 0;
    const p = createGogProvider(vi.fn(async () => ++page === 1 ? json({ items: [release('1')], next_page_token: 'next' }) : json({ message: 'fixture-secret' }, 503)));
    await expect(p.library(token, signal)).rejects.toThrow('GOG is unavailable');
  });
  it('rejects a repeated pagination cursor', async () => {
    const p = createGogProvider(vi.fn(async () => json({ items: [], next_page_token: 'same' })));
    await expect(p.library(token, signal)).rejects.toThrow(GogError);
  });
  it('accepts an explicitly empty library', async () => {
    expect(await createGogProvider(vi.fn(async () => json({ items: [] }))).library(token, signal)).toEqual([]);
  });
  it.each([{}, { items: [{}] }, { items: [release('../1')] }])('rejects malformed provider ownership', async (body) => {
    await expect(createGogProvider(vi.fn(async () => json(body))).library(token, signal)).rejects.toThrow(GogError);
  });
  it('exposes reconnect state on rejected tokens without provider error text', async () => {
    const p = createGogProvider(vi.fn(async () => json({ access_token: 'fixture-secret' }, 401)));
    await expect(p.profile(token, signal)).rejects.toMatchObject({ code: 'expired' });
    await expect(p.profile(token, signal)).rejects.not.toThrow('fixture-secret');
  });
  it('bounds response bytes and suppresses network exception details', async () => {
    const large = createGogProvider(vi.fn(async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))));
    await expect(large.profile(token, signal)).rejects.toThrow(GogError);
    const broken = createGogProvider(vi.fn(async () => { throw new Error('fixture-access'); }));
    await expect(broken.profile(token, signal)).rejects.not.toThrow('fixture-access');
  });
  it('does not use an identity response belonging to another user', async () => {
    const p = createGogProvider(vi.fn(async () => json({ id: '8', username: 'Someone else' })));
    await expect(p.profile(token, signal)).rejects.toThrow(GogError);
  });
});
