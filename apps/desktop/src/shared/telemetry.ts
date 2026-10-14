/** Telemetry state as it crosses IPC, and the disclosure copy — shared because the first-run
 *  screen, Settings and the site's privacy page must list exactly the same fields. Adding a
 *  heartbeat field means changing HEARTBEAT_FIELDS (or OUTCOME_FIELDS) here, the catalog's parseHeartbeat, and
 *  apps/loadkit-site/lib/privacy-copy.ts together. No node or Electron imports: src/shared. */
export type TelemetryState = { decided: boolean; enabled: boolean; installId: string };
export type TelemetryResult = { ok: true } | { ok: false; error: string };

export const USAGE_REPORT_TITLE = 'Help keep Loadkit alive.';
export const USAGE_REPORT_BODY = [
  'Once a day Loadkit sends a small anonymous report: app version, platform, device type, window mode, whether the last session closed cleanly, whether the last update worked, and your timezone and language. It carries a random id so installs can be counted, not you.',
  'When you apply or undo a fix, Loadkit also sends what happened, along with that report: which fix it was (which also tells us the game), whether it worked, the type of error if it did not, the catalog release, the store, and the compatibility tool and its version. Results wait on your device until the next report.',
  'It never sends your library, your account, file paths, hardware ids, or your IP address.',
  'You can turn this off any time in Settings.',
] as const;
export const KEEP_ON = 'Keep on';
export const TURN_OFF = 'Turn off';

export const HEARTBEAT_FIELDS = [
  'app version', 'platform', 'device type', 'window mode', 'whether the last session closed cleanly',
  'whether the last update worked', 'timezone', 'language', 'a random install id',
] as const;
/** Fix results that ride along with the daily report when there are any (telemetry/outcomes.ts). */
export const OUTCOME_FIELDS = [
  'which fix was applied or undone, which also tells us the game', 'whether it worked', 'the type of error, if it did not',
  'the catalog release', 'the store', 'the compatibility tool and its version',
] as const;
export const NEVER_SENT = ['your library', 'your account', 'file paths', 'hardware ids', 'your IP address'] as const;
