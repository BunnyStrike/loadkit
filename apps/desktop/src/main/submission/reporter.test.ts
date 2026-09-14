import { describe, expect, it, vi } from 'vitest';
import { createTipReporter } from './reporter';

const ctx = { appVersion: '0.1.37', platform: 'linux' as const, deviceClass: 'steam-machine', launcher: 'steam', presentation: 'desktop' as const };
const draft = { kind: 'game-fix' as const, body: 'Disable esync.', gameName: 'DS2', gameSlug: 'dead-space-2', links: [], contact: null };

describe('createTipReporter', () => {
  it('reports ok on a 204', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const r = createTipReporter({ endpoint: 'https://x.test', fetchImpl: fetchImpl as never, log: () => {} });
    expect(await r.send(draft, ctx)).toEqual({ ok: true });
  });

  it('marks contextSource observed, since the app measured this itself', async () => {
    // Typed explicitly (deviation from the brief's untyped `vi.fn(async () => ...)`): TS infers
    // T from the 0-arg implementation, so `.mock.calls` becomes `[][]` and `calls[0][1]` fails
    // to typecheck (TS2493) even though it works at runtime. Declaring T = typeof fetch keeps
    // the same runtime mock while giving `.mock.calls[0][1]` its real (RequestInit) type; the
    // `!` below is needed only because fetch's own `init` parameter is itself optional.
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const r = createTipReporter({ endpoint: 'https://x.test', fetchImpl: fetchImpl as never, log: () => {} });
    await r.send(draft, ctx);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toMatchObject({ source: 'desktop', contextSource: 'observed' });
  });

  it('gives a distinct error for a rate limit so the user is told to wait', async () => {
    const r = createTipReporter({ endpoint: 'https://x.test', fetchImpl: (async () => new Response(null, { status: 429 })) as never, log: () => {} });
    const out = await r.send(draft, ctx);
    expect(out).toEqual({ ok: false, error: 'rate-limited' });
  });

  it('never throws on a network failure', async () => {
    const r = createTipReporter({ endpoint: 'https://x.test', fetchImpl: (async () => { throw new Error('offline'); }) as never, log: () => {} });
    expect(await r.send(draft, ctx)).toEqual({ ok: false, error: 'network' });
  });
});
