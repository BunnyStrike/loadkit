import { vi } from 'vitest';
import type { DeveloperStatus, DeveloperToolsStatus, LoadkitApi } from '@shared/types';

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
  setTool: vi.fn(() => Promise.resolve({ ok: true as const })),
  getLogs: vi.fn(() => Promise.resolve({ lines: ['[main] started'], engineNote: 'Engine logs are separate.' })),
  exportLogs: vi.fn(() => Promise.resolve({ ok: true as const, path: '/home/deck/loadkit-export.log' })),
  runDoctor: vi.fn(() => Promise.resolve(null)),
  rescanInbox: vi.fn(() => Promise.resolve({ ok: true as const })),
  removePushed: vi.fn(() => Promise.resolve({ ok: true as const })),
  playPushedGame: vi.fn(() => Promise.resolve({ ok: true as const })),
  stopPushedGame: vi.fn(() => Promise.resolve({ ok: true as const })),
  followTrack: vi.fn(() => Promise.resolve({ ok: true as const })),
  removePushedGame: vi.fn(() => Promise.resolve({ ok: true as const })),
  runBuild: vi.fn(() => Promise.resolve({ ok: true as const })),
  rotateAgentToken: vi.fn(() => Promise.resolve({ ok: true as const })),
  onAgentNavigate: vi.fn(() => () => {}),
} as unknown as LoadkitApi['developer']);

export const mkTools = (over: Partial<DeveloperToolsStatus> = {}): DeveloperToolsStatus => ({
  on: { logs: false, doctor: false, keepAwake: false, shell: false, push: false, agent: false },
  keepAwake: { active: false }, agent: { listening: false }, push: { builds: [], recipes: [] }, ...over,
});
