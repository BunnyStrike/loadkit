import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initTelemetry } from './index';
import { INITIAL_DELAY_MS } from './schedule';
import { CONSENT_VERSION } from './consent';
import type { QueuedOutcome } from './outcomes';

const ID = '0b8e1c2a-1111-4222-8333-444455556666';
const outcome: QueuedOutcome = { releaseVersion: 3, recipeId: ID, check: 'apply', outcome: 'pass', errorCode: null, store: 'steam' };

let dir: string;
beforeEach(() => { vi.useFakeTimers(); dir = mkdtempSync(join(tmpdir(), 'tele-')); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

function make() {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (url: string) => { calls.push(url); return new Response(null, { status: 202 }); });
  const t = initTelemetry({
    userData: dir, appVersion: '0.1.53', platform: 'darwin', deviceClass: 'desktop' as never, fullscreen: false,
    locale: 'en-US', sessionId: 's', fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {},
  });
  const queued = () => {
    const p = join(dir, 'loadkit', 'content-outcomes.json');
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as unknown[]) : [];
  };
  const outcomeCalls = () => calls.filter((u) => u.endsWith('/outcomes'));
  const tick = async () => { t.start(); await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS); t.onQuit(); };
  return { t, queued, calls, outcomeCalls, tick };
}

describe('initTelemetry outcome queue (consent and install id)', () => {
  it('recordOutcome while undecided queues nothing and sends nothing', async () => {
    const { t, queued, calls, tick } = make();
    t.recordOutcome(outcome);
    expect(queued()).toEqual([]);
    await tick();
    expect(calls).toEqual([]);
  });

  it('a consent saved by an older app version (no version) is undecided, so nothing is queued or sent', async () => {
    mkdirSync(join(dir, 'loadkit'), { recursive: true });
    writeFileSync(join(dir, 'loadkit', 'telemetry.json'), JSON.stringify({ decided: true, enabled: true, decidedAt: 'x' }));
    const { t, queued, calls, tick } = make();
    expect(t.getState().decided).toBe(false);
    t.recordOutcome(outcome);
    expect(queued()).toEqual([]);
    await tick();
    expect(calls).toEqual([]);
  });

  it.each([
    ['setEnabled(false)', (t: ReturnType<typeof make>['t']) => t.setEnabled(false)],
    ['decide(false)', (t: ReturnType<typeof make>['t']) => t.decide(false)],
  ])('%s empties the queue and the next tick sends nothing', async (_n, off) => {
    const { t, queued, calls, tick } = make();
    t.decide(true);
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    t.recordOutcome(outcome);
    expect(queued()).toHaveLength(1);
    off(t);
    expect(queued()).toEqual([]);
    await tick();
    expect(calls).toEqual([]);
  });

  it('resetInstallId empties the queue so old-id outcomes are never sent under the new id', async () => {
    const { t, queued, outcomeCalls, tick } = make();
    t.decide(true);
    await vi.advanceTimersByTimeAsync(0);
    t.recordOutcome(outcome);
    t.resetInstallId();
    expect(queued()).toEqual([]);
    await tick();
    expect(outcomeCalls()).toEqual([]);
  });

});

describe('initTelemetry outcomes go out only with a successfully sent daily report', () => {
  function consented(heartbeatStatus = 202, lastSentAgoMs: number | null = null) {
    mkdirSync(join(dir, 'loadkit'), { recursive: true });
    writeFileSync(join(dir, 'loadkit', 'telemetry.json'), JSON.stringify({ decided: true, enabled: true, decidedAt: 'x', version: CONSENT_VERSION }));
    if (lastSentAgoMs !== null) writeFileSync(join(dir, 'loadkit', 'telemetry-sent'), String(Date.now() - lastSentAgoMs));
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => { calls.push(url); return new Response(null, { status: url.endsWith('/outcomes') ? 202 : heartbeatStatus }); });
    const t = initTelemetry({
      userData: dir, appVersion: '0.1.53', platform: 'darwin', deviceClass: 'desktop' as never, fullscreen: false,
      locale: 'en-US', sessionId: 's', fetchImpl: fetchImpl as unknown as typeof fetch, log: () => {},
    });
    t.recordOutcome(outcome);
    const queued = () => JSON.parse(readFileSync(join(dir, 'loadkit', 'content-outcomes.json'), 'utf8')) as unknown[];
    const run = async () => { t.start(); await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS); t.onQuit(); };
    return { calls, queued, run, outcomeCalls: () => calls.filter((u) => u.endsWith('/outcomes')) };
  }

  it('a relaunch inside the gap sends no report and no outcomes; the queue is kept', async () => {
    const c = consented(202, 3_600_000);
    await c.run();
    expect(c.calls).toEqual([]);
    expect(c.queued()).toHaveLength(1);
  });
  it('a dropped report leaves the outcomes queued and sends none', async () => {
    const c = consented(500);
    await c.run();
    expect(c.calls).toHaveLength(1);
    expect(c.outcomeCalls()).toEqual([]);
    expect(c.queued()).toHaveLength(1);
  });
  it('a sent report is followed by the outcomes', async () => {
    const c = consented(202);
    await c.run();
    expect(c.calls).toHaveLength(2);
    expect(c.outcomeCalls()).toHaveLength(1);
    expect(c.queued()).toEqual([]);
  });
});
