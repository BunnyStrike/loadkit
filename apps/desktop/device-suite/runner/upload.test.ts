// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { RunSummary } from './report';
import { apiOrigin, fetchPreviousFlaky, readSuiteToken, uploadRun } from './upload';

const TOKEN = 'tok-secret-123';
const ORIGIN = 'https://api.example.test';

const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  runId: 'uuid-1',
  version: '0.1.58',
  gitSha: 'abc',
  appImageSha256: 'a'.repeat(64),
  device: 'dev',
  startedAt: '2026-10-28T12:00:00.000Z',
  endedAt: '2026-10-28T12:10:00.000Z',
  outcome: 'pass',
  blocking: [],
  overrideReason: null,
  cleanup: { ok: true, steps: [] },
  results: [],
  latency: null,
  skippedModelsReason: null,
  ...over,
});

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const deps = (fetchFn: typeof fetch, ...token: [] | [undefined]) => ({ fetch: fetchFn, token: token.length ? undefined : TOKEN, apiOrigin: ORIGIN });

it('apiOrigin defaults to production and honours LOADKIT_API_BASE', () => {
  expect(apiOrigin({})).toBe('https://api.getloadkit.com');
  expect(apiOrigin({ LOADKIT_API_BASE: 'http://localhost:8787' })).toBe('http://localhost:8787');
});

it('uploadRun posts the summary with the bearer token and returns the id', async () => {
  const f = vi.fn(async () => reply(200, { id: 'uuid-1' }));
  const summary = run();
  expect(await uploadRun(summary, deps(f as unknown as typeof fetch))).toEqual({ ok: true, id: 'uuid-1' });
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(`${ORIGIN}/api/v1/device-suite/runs`);
  expect(init.method).toBe('POST');
  expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  expect(JSON.parse(init.body as string)).toEqual(summary);
});

it('uploadRun refuses without a token, sending nothing', async () => {
  const f = vi.fn();
  const r = await uploadRun(run(), deps(f as unknown as typeof fetch, undefined));
  expect(r).toMatchObject({ ok: false });
  expect((r as { reason: string }).reason).toMatch(/LOADKIT_DEVICE_SUITE_TOKEN/);
  expect(f).not.toHaveBeenCalled();
});

it('uploadRun refuses a body over 512 KB, sending nothing', async () => {
  const f = vi.fn();
  const big = run({ results: [{ id: 'x', scenario: 'S', status: 'pass', detail: 'x'.repeat(600 * 1024) }] });
  const r = await uploadRun(big, deps(f as unknown as typeof fetch));
  expect(r).toMatchObject({ ok: false });
  expect((r as { reason: string }).reason).toMatch(/512 KB/);
  expect(f).not.toHaveBeenCalled();
});

it.each([
  [401, /401/],
  [409, /duplicate/i],
  [413, /413/],
  [500, /500/],
])('uploadRun maps status %i to a reason', async (status, pattern) => {
  const r = await uploadRun(run(), deps((async () => reply(status)) as unknown as typeof fetch));
  expect(r.ok).toBe(false);
  expect((r as { reason: string }).reason).toMatch(pattern);
});

it('uploadRun turns a network error into a reason and never throws or leaks the token', async () => {
  const f = (async () => {
    throw new Error(`connect ECONNREFUSED while sending ${TOKEN}`);
  }) as unknown as typeof fetch;
  const r = await uploadRun(run(), deps(f));
  expect(r.ok).toBe(false);
  const reason = (r as { reason: string }).reason;
  expect(reason).toMatch(/network/i);
  expect(reason).toContain('ECONNREFUSED');
  expect(reason).not.toContain(TOKEN);
});

it('uploadRun refuses a success reply that has no id', async () => {
  const r = await uploadRun(run(), deps((async () => reply(200, {})) as unknown as typeof fetch));
  expect(r.ok).toBe(false);
});

it('fetchPreviousFlaky asks for the device and returns the flaky ids', async () => {
  const f = vi.fn(async () => reply(200, { runId: 'r1', flaky: ['feel.repeat', 'crash.replug'] }));
  expect(await fetchPreviousFlaky('steam machine', deps(f as unknown as typeof fetch))).toEqual(['feel.repeat', 'crash.replug']);
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(`${ORIGIN}/api/v1/device-suite/previous?device=steam%20machine`);
  expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
});

it('fetchPreviousFlaky throws on a 500, a missing token, a network error and a malformed body', async () => {
  await expect(fetchPreviousFlaky('d', deps((async () => reply(500)) as unknown as typeof fetch))).rejects.toThrow(/500/);
  const f = vi.fn();
  await expect(fetchPreviousFlaky('d', deps(f as unknown as typeof fetch, undefined))).rejects.toThrow(/LOADKIT_DEVICE_SUITE_TOKEN/);
  expect(f).not.toHaveBeenCalled();
  await expect(fetchPreviousFlaky('d', deps((async () => { throw new Error('offline'); }) as unknown as typeof fetch))).rejects.toThrow(/offline/);
  await expect(fetchPreviousFlaky('d', deps((async () => reply(200, { runId: null })) as unknown as typeof fetch))).rejects.toThrow(/flaky/);
});

const files = (map: Record<string, string>) => (path: string) => map[path];
const paths = { appEnvPath: '/app/.env.prod', rootEnvPath: '/root/.env' };

it('readSuiteToken prefers the environment, then .env.prod, then the root .env', () => {
  const read = files({
    '/app/.env.prod': 'OTHER=1\nLOADKIT_DEVICE_SUITE_TOKEN="from-prod"\n',
    '/root/.env': 'LOADKIT_DEVICE_SUITE_TOKEN=from-root\n',
  });
  expect(readSuiteToken({ env: { LOADKIT_DEVICE_SUITE_TOKEN: 'from-env' }, readFile: read, ...paths })).toBe('from-env');
  expect(readSuiteToken({ env: {}, readFile: read, ...paths })).toBe('from-prod');
  expect(readSuiteToken({ env: {}, readFile: files({ '/root/.env': 'LOADKIT_DEVICE_SUITE_TOKEN=from-root' }), ...paths })).toBe('from-root');
  expect(readSuiteToken({ env: {}, readFile: files({}), ...paths })).toBeUndefined();
  expect(readSuiteToken({ env: { LOADKIT_DEVICE_SUITE_TOKEN: '' }, readFile: files({ '/app/.env.prod': 'LOADKIT_DEVICE_SUITE_TOKEN=\n' }), ...paths })).toBeUndefined();
});
