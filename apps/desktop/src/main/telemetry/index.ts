import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { DeviceClassSlug } from '../../shared/types';
import type { TelemetryState } from '../../shared/telemetry';
import { installIdPath, resetInstallId, resolveInstallId } from './install-id';
import { loadConsent, saveConsent, telemetryStatePath, type ConsentState } from './consent';
import { cleanExitFrom, markSessionEnd, markSessionStart, sessionMarkerPath } from './session-marker';
import { lastUpdatePath, readLastUpdate, writeLastUpdate } from './last-update';
import { buildHeartbeat } from './heartbeat';
import { TELEMETRY_ENDPOINT, createTelemetryReporter } from './reporter';
import { createTelemetrySchedule, lastSentPath } from './schedule';
import type { TelemetryIpcDeps } from './ipc';

export interface TelemetryOptions {
  userData: string;
  appVersion: string;
  platform: NodeJS.Platform;
  deviceClass: DeviceClassSlug;
  fullscreen: boolean;
  locale: string;
  sessionId: string;
  fetchImpl?: typeof fetch;
  log(msg: string): void;
  now?: () => string;
}

export type TelemetryHandle = TelemetryIpcDeps & {
  start(): void;
  onQuit(): void;
  recordUpdate(e: { to: string | null; result: 'ok' | 'failed' }): void;
};

const readText = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const writeText = (p: string, s: string): void => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };

export function initTelemetry(o: TelemetryOptions): TelemetryHandle {
  const now = o.now ?? (() => new Date().toISOString());
  const idPath = installIdPath(o.userData);
  const statePath = telemetryStatePath(o.userData);
  const markerPath = sessionMarkerPath(o.userData);
  const updatePath = lastUpdatePath(o.userData);
  const sentPath = lastSentPath(o.userData);

  const installIdResult = resolveInstallId({ read: () => readText(idPath), write: (id) => writeText(idPath, id), generate: randomUUID });
  let installId = installIdResult.id;
  const { minted } = installIdResult;
  let consent: ConsentState = loadConsent(readText, statePath);
  const { markerExisted } = markSessionStart({ exists: existsSync, write: writeText }, markerPath, o.sessionId);
  const cleanExit = cleanExitFrom({ markerExisted, firstRun: minted });

  const reporter = createTelemetryReporter({ endpoint: TELEMETRY_ENDPOINT, fetchImpl: o.fetchImpl ?? fetch, log: o.log });
  const schedule = createTelemetrySchedule({
    isEnabled: () => consent.decided && consent.enabled,
    build: () => buildHeartbeat({
      installId, appVersion: o.appVersion, platform: o.platform, deviceClass: o.deviceClass, fullscreen: o.fullscreen,
      cleanExit, lastUpdate: readLastUpdate(readText, updatePath),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: o.locale,
    }),
    send: (hb) => reporter.send(hb),
    setTimeout, setInterval, clearTimeout, clearInterval,
    readLastSent: () => {
      const raw = readText(sentPath);
      if (raw === null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    },
    writeLastSent: (at) => writeText(sentPath, String(at)),
    now: () => Date.now(),
  });

  const getState = (): TelemetryState => ({ decided: consent.decided, enabled: consent.decided ? consent.enabled : false, installId });
  return {
    getState,
    decide(on) { consent = saveConsent(writeText, statePath, on, now); if (on) schedule.sendNow(); },
    setEnabled(on) { consent = saveConsent(writeText, statePath, on, now); if (on) schedule.sendNow(); },
    resetInstallId() { installId = resetInstallId({ write: (id) => writeText(idPath, id), generate: randomUUID }); },
    start: () => schedule.start(),
    onQuit() { schedule.stop(); markSessionEnd({ remove: unlinkSync }, markerPath); },
    recordUpdate: (e) => writeLastUpdate(writeText, updatePath, { from: o.appVersion, to: e.to, result: e.result, at: now() }),
  };
}
