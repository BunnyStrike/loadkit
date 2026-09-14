import { describe, expect, it } from 'vitest';
import { createStore } from 'jotai';
import { loadTelemetryInto, telemetryAtom } from './telemetry';

describe('loadTelemetryInto', () => {
  it('seeds the atom from main', async () => {
    const store = createStore();
    await loadTelemetryInto(store, { get: async () => ({ decided: false, enabled: false, installId: 'id' }) });
    expect(store.get(telemetryAtom)).toEqual({ decided: false, enabled: false, installId: 'id' });
  });
  it('a failed or malformed load leaves the fail-closed default (no screen, nothing sent)', async () => {
    const store = createStore();
    await loadTelemetryInto(store, { get: async () => { throw new Error('ipc'); } });
    expect(store.get(telemetryAtom)).toEqual({ decided: true, enabled: false, installId: '' });
    await loadTelemetryInto(store, { get: async () => ({ decided: 'no' } as never) });
    expect(store.get(telemetryAtom)).toEqual({ decided: true, enabled: false, installId: '' });
  });
});
