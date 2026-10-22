import { vi } from 'vitest';
import type { DeveloperStatus, LoadkitApi } from '@shared/types';

export const mkStatus = (over: Partial<DeveloperStatus> = {}): DeveloperStatus => ({
  available: true, unlocked: true, access: { on: false, user: 'deck', port: 2222 },
  keys: [], devtools: { enabled: false, live: false }, history: [], ...over,
});

export const mkApi = (): LoadkitApi['developer'] => ({
  getStatus: vi.fn(), unlock: vi.fn(), hide: vi.fn(),
  setAccess: vi.fn(() => Promise.resolve({ ok: true as const })),
  setDevtools: vi.fn(() => Promise.resolve({ ok: true as const })),
  extend: vi.fn(() => Promise.resolve({ ok: true as const })),
  startPairing: vi.fn(() => Promise.resolve({ ok: true as const })),
  stopPairing: vi.fn(() => Promise.resolve()),
  confirmPairedKey: vi.fn(() => Promise.resolve({ ok: true as const })),
  removeKey: vi.fn(() => Promise.resolve({ ok: true as const })),
  listExistingKeys: vi.fn(() => Promise.resolve([])),
  clearLogs: vi.fn(() => Promise.resolve({ ok: true as const })),
  addExistingKey: vi.fn(() => Promise.resolve({ ok: true as const })),
  onChanged: vi.fn(() => () => {}),
} as unknown as LoadkitApi['developer']);
