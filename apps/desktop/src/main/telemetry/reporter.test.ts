import { describe, expect, it, vi } from 'vitest';
import { createTelemetryReporter } from './reporter';
import type { Heartbeat } from './heartbeat';

const hb: Heartbeat = { installId: 'id', appVersion: '0.1.24', platform: 'linux', deviceClass: 'x', presentation: 'desktop', cleanExit: null, lastUpdate: null, timezone: 'UTC', locale: 'en' };

function make(res: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const logs: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init: init ?? {} }); return res(); }) as typeof fetch;
  const r = createTelemetryReporter({ endpoint: 'https://api.example/t', fetchImpl, log: (m) => logs.push(m), timeoutMs: 50 });
  return { r, calls, logs };
}

describe('createTelemetryReporter', () => {
  it('POSTs JSON and reports sent on 204', async () => {
    const { r, calls } = make(async () => new Response(null, { status: 204 }));
    expect(await r.send(hb)).toBe('sent');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual(hb);
    expect((calls[0].init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });
  it('4xx is dropped and logged; 5xx and network failure are dropped and logged; never throws', async () => {
    expect(await make(async () => new Response(null, { status: 400 })).r.send(hb)).toBe('dropped');
    expect(await make(async () => new Response(null, { status: 503 })).r.send(hb)).toBe('dropped');
    const net = make(async () => { throw new Error('offline'); });
    expect(await net.r.send(hb)).toBe('dropped');
    expect(net.logs.some((l) => l.includes('offline'))).toBe(true);
  });
  it('at most one in flight: a send during a send is busy', async () => {
    let release!: () => void;
    const { r } = make(() => new Promise<Response>((res) => { release = () => res(new Response(null, { status: 204 })); }));
    const first = r.send(hb);
    expect(await r.send(hb)).toBe('busy');
    release();
    expect(await first).toBe('sent');
  });
  it('times out', async () => {
    vi.useFakeTimers();
    const { r } = make(() => new Promise<Response>(() => {}));
    const p = r.send(hb);
    await vi.advanceTimersByTimeAsync(60);
    expect(await p).toBe('dropped');
    vi.useRealTimers();
  });
});
