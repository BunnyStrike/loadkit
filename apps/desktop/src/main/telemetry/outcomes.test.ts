import { describe, expect, it, vi } from 'vitest';
import { outcomeErrorCode } from '@rig/catalog/content-checks';
import { OUTCOMES_ENDPOINT, buildOutcome, createOutcomeQueue, flushOutcomes, type QueuedOutcome } from './outcomes';

const ID = '0b8e1c2a-1111-4222-8333-444455556666';
const item = (n = 1, extra: Partial<QueuedOutcome> = {}): QueuedOutcome =>
  ({ releaseVersion: n, recipeId: ID, check: 'apply', outcome: 'pass', errorCode: null, store: 'steam', ...extra });

function memFs(initial: string | null = null) {
  let text = initial;
  return {
    fs: { readText: () => text, writeText: (_p: string, s: string) => { text = s; } },
    get text() { return text; },
  };
}

describe('createOutcomeQueue', () => {
  it('drops items whose errorCode disagrees with the outcome, and never carries executableSha256', () => {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    q.record(item(1, { outcome: 'fail', errorCode: null }));
    q.record(item(2, { outcome: 'pass', errorCode: 'hash-mismatch' }));
    q.record({ ...item(3), executableSha256: 'a'.repeat(64) } as QueuedOutcome);
    const all = q.take(10);
    expect(all.map((o) => o.releaseVersion)).toEqual([3]);
    expect('executableSha256' in all[0]!).toBe(false);
  });
  it('record never throws when the write fails, and logs', () => {
    const log = vi.fn();
    const q = createOutcomeQueue({ path: 'p', fs: { readText: () => null, writeText: () => { throw new Error('disk full'); } }, log });
    expect(() => q.record(item())).not.toThrow();
    expect(log).toHaveBeenCalled();
  });
  it('caps at 200, dropping the oldest', () => {
    const m = memFs();
    const q = createOutcomeQueue({ path: 'p', fs: m.fs });
    for (let i = 1; i <= 205; i++) q.record(item(i));
    const all = q.take(1000);
    expect(all).toHaveLength(200);
    expect(all[0]!.releaseVersion).toBe(6);
    expect(all[199]!.releaseVersion).toBe(205);
  });
  it('treats a corrupt file as empty and rewrites it', () => {
    const m = memFs('{not json');
    const q = createOutcomeQueue({ path: 'p', fs: m.fs });
    expect(q.take(5)).toEqual([]);
    expect(m.text).toBe('[]');
    q.record(item());
    expect(q.take(5)).toHaveLength(1);
  });
  it('take returns oldest first and removes them; restore puts them back in front', () => {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    for (let i = 1; i <= 60; i++) q.record(item(i));
    const first = q.take(50);
    expect(first.map((x) => x.releaseVersion)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    q.restore(first);
    expect(q.take(1)[0]!.releaseVersion).toBe(1);
  });
  it('stores only whitelisted keys, lower-cases ids and drops an invalid runnerVersion', () => {
    const m = memFs();
    const q = createOutcomeQueue({ path: 'p', fs: m.fs });
    q.record({ ...item(1, { recipeId: ID.toUpperCase(), runnerVersion: 'C:\\Users\\bob', runner: 'proton' }), path: '/home/bob' } as QueuedOutcome);
    const [saved] = JSON.parse(m.text!);
    expect(saved).toEqual({ ...item(1), runner: 'proton' });
  });
  it('rejects a non-numeric release version', () => {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    q.record(item(1, { releaseVersion: undefined as unknown as number }));
    expect(q.take(5)).toEqual([]);
  });
  it('error reasons map through outcomeErrorCode into stored items', () => {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    q.record(item(1, { outcome: 'fail', errorCode: outcomeErrorCode('sha256 mismatch for file') }));
    expect(q.take(1)[0]!.errorCode).toBe('hash-mismatch');
  });
});

describe('flushOutcomes', () => {
  const env = () => ({ installId: ID.toUpperCase(), appVersion: '0.1.52', platform: 'darwin', deviceClass: 'desktop' });
  function setup(status: number | Error, enabled = () => true) {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    q.record(item(1)); q.record(item(2));
    const fetchImpl = vi.fn(async () => { if (status instanceof Error) throw status; return new Response(null, { status }); });
    const run = () => flushOutcomes({ queue: q, consentEnabled: enabled, envelope: env, fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {} });
    return { q, fetchImpl, run };
  }
  it('consent off: skipped, nothing sent, queue cleared', async () => {
    const { q, fetchImpl, run } = setup(202, () => false);
    expect(await run()).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(q.take(10)).toEqual([]);
  });
  it('202 removes items and sends the exact envelope', async () => {
    const { q, fetchImpl, run } = setup(202);
    expect(await run()).toBe('sent');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(OUTCOMES_ENDPOINT);
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body).sort()).toEqual(['appVersion', 'deviceClass', 'installId', 'outcomes', 'platform']);
    expect(body.installId).toBe(ID);
    expect(body.outcomes).toHaveLength(2);
    expect(q.take(10)).toEqual([]);
  });
  it('400 drops without retrying', async () => {
    const { q, run } = setup(400);
    expect(await run()).toBe('dropped');
    expect(q.take(10)).toEqual([]);
  });
  it.each([429, 500, 502, 503])('%i restores the items', async (s) => {
    const { q, run } = setup(s);
    expect(await run()).toBe('retry');
    expect(q.take(10)).toHaveLength(2);
  });
  it('network error restores the items', async () => {
    const { q, run } = setup(new Error('offline'));
    expect(await run()).toBe('retry');
    expect(q.take(10)).toHaveLength(2);
  });
  it('does not resurrect items if consent turned off while the request was in flight', async () => {
    let on = true;
    const { q, run } = setup(new Error('offline'), () => on);
    const fetchImpl = vi.fn(async () => { on = false; throw new Error('offline'); });
    const p = flushOutcomes({ queue: q, consentEnabled: () => on, envelope: env, fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {} });
    expect(await p).toBe('retry');
    expect(q.take(10)).toEqual([]);
    void run;
  });
  it('does not restore under a new install id after a reset mid-flight', async () => {
    let epoch = 0;
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    q.record(item(1));
    const fetchImpl = vi.fn(async () => { epoch++; return new Response(null, { status: 503 }); });
    await flushOutcomes({ queue: q, consentEnabled: () => true, envelope: env, fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {}, epoch: () => epoch });
    expect(q.take(10)).toEqual([]);
  });
  it('sends batches of at most 50', async () => {
    const q = createOutcomeQueue({ path: 'p', fs: memFs().fs });
    for (let i = 1; i <= 120; i++) q.record(item(i));
    const sizes: number[] = [];
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => { sizes.push(JSON.parse(init.body as string).outcomes.length); return new Response(null, { status: 202 }); });
    await flushOutcomes({ queue: q, consentEnabled: () => true, envelope: env, fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {} });
    expect(sizes).toEqual([50, 50, 20]);
  });
});

describe('buildOutcome', () => {
  const base = { check: 'apply' as const, recipeId: ID, gameKey: 'steam:123', releaseVersion: 7, errorCodeFor: outcomeErrorCode };
  it('maps a failure reason to a coarse code and never stores the reason', () => {
    const o = buildOutcome({ ...base, result: { ok: false, reason: 'sha256 mismatch at C:\\Users\\bob\\x' }, runtime: { runner: 'proton', runnerVersion: '9.0-3' } })!;
    expect(o).toEqual({ releaseVersion: 7, recipeId: ID, check: 'apply', outcome: 'fail', errorCode: 'hash-mismatch', store: 'steam', runner: 'proton', runnerVersion: '9.0-3' });
    expect(JSON.stringify(o)).not.toContain('bob');
  });
  it('records a pass with a null error code', () => {
    expect(buildOutcome({ ...base, check: 'revert', result: { ok: true } })).toMatchObject({ check: 'revert', outcome: 'pass', errorCode: null });
  });
  it('records nothing without a numeric release version', () => {
    expect(buildOutcome({ ...base, releaseVersion: undefined, result: { ok: true } })).toBeNull();
    expect(buildOutcome({ ...base, releaseVersion: '7', result: { ok: true } })).toBeNull();
  });
  it('skips the automatic pre-launch refusal and unknown stores', () => {
    expect(buildOutcome({ ...base, result: { ok: false, reason: 'This fix needs a person to apply it, so it was not applied automatically.' } })).toBeNull();
    expect(buildOutcome({ ...base, gameKey: 'manual:abc', result: { ok: true } })).toBeNull();
  });
});
