import { describe, expect, it } from 'vitest';
import { registerTelemetryIpc, type TelemetryIpcDeps } from './ipc';

function fakeIpc() {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  return { ipc: { handle: (ch: string, h: (...a: unknown[]) => unknown) => { handlers.set(ch, h); } }, call: (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a), channels: () => [...handlers.keys()] };
}

describe('registerTelemetryIpc', () => {
  it('registers the four channels and forwards', () => {
    const calls: string[] = [];
    const deps: TelemetryIpcDeps = {
      getState: () => ({ decided: true, enabled: true, installId: 'id' }),
      decide: (on) => { calls.push(`decide:${on}`); },
      setEnabled: (on) => { calls.push(`set:${on}`); },
      resetInstallId: () => { calls.push('reset'); },
    };
    const f = fakeIpc();
    registerTelemetryIpc(f.ipc, deps);
    expect(f.channels().sort()).toEqual(['loadkit:telemetry:decide', 'loadkit:telemetry:get', 'loadkit:telemetry:resetInstallId', 'loadkit:telemetry:setEnabled']);
    expect(f.call('loadkit:telemetry:get')).toEqual({ decided: true, enabled: true, installId: 'id' });
    expect(f.call('loadkit:telemetry:decide', true)).toEqual({ ok: true });
    expect(f.call('loadkit:telemetry:setEnabled', false)).toEqual({ ok: true });
    expect(f.call('loadkit:telemetry:resetInstallId')).toEqual({ ok: true });
    expect(calls).toEqual(['decide:true', 'set:false', 'reset']);
  });
  it('a throwing write becomes ok:false with the message, never a rejection', () => {
    const f = fakeIpc();
    registerTelemetryIpc(f.ipc, { getState: () => ({ decided: false, enabled: false, installId: '' }), decide: () => { throw new Error('ENOSPC'); }, setEnabled: () => {}, resetInstallId: () => {} });
    expect(f.call('loadkit:telemetry:decide', true)).toEqual({ ok: false, error: 'ENOSPC' });
  });
});
